import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { takeBody } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import type { Caller, Services } from "../server/services.ts";
import { readUserSettings } from "../storage/settings.ts";
import { keyOf, sameOrigin } from "../web/origin.ts";
import type { Voice } from "./voice.ts";
import { checkWav, mostSoundBytes } from "./wav.ts";

const transcribePath = "/api/voice/transcribe";
const speakPath = "/api/voice/speak";
const patience = 60_000;
/** The page sends two at once. The rest is for a second tab. Each holds its sound in memory. */
const mostAtOnce = 6;
const SpeakRequest = z.object({ text: z.string().trim().min(1).max(1000), voice: z.string().max(200) });
const languageTag = /^([a-z]{2,3})(?:-[a-z0-9-]{1,30})?$/i;

/** Sound in and sound out. Both only for a page of this server with a session, and both keep nothing. */
export function voiceRoute({ config }: Pick<Services, "config">, voice: Voice): Route {
  const working = new Map<string, number>();
  const answer = (response: ServerResponse, status: number, body: object): true => {
    if (!response.destroyed) response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(body));
    return true;
  };
  async function hear({ user }: Caller, request: IncomingMessage, response: ServerResponse, url: URL, signal: AbortSignal): Promise<true> {
    const asked = url.searchParams.get("language");
    const language = asked ? languageTag.exec(asked)?.[1]?.toLowerCase() : undefined;
    if (asked && !language) return answer(response, 400, { problem: "That is not a language." });
    if ((request.headers["content-type"] ?? "").split(";")[0]?.trim() !== "audio/wav") return answer(response, 415, { problem: "Only WAV sound is taken here." });
    const sound = await takeBody(request, mostSoundBytes);
    if (!sound) return answer(response, 413, { problem: "This piece of sound is too long." });
    checkWav(sound);
    return answer(response, 200, { text: await voice.transcribe(user.id, sound, language, signal) });
  }
  async function say({ user, space }: Caller, request: IncomingMessage, response: ServerResponse, signal: AbortSignal): Promise<true> {
    const body = await takeBody(request, 20_000);
    let given: unknown;
    try { given = JSON.parse(body?.toString("utf8") ?? ""); } catch { given = undefined; }
    const input = SpeakRequest.safeParse(given);
    if (!input.success) return answer(response, 400, { problem: "Only a text of up to 1,000 characters is read aloud here." });
    const sound = await voice.speak(user.id, { ...input.data, speed: readUserSettings(space.db).voice.speed }, signal);
    if (!response.destroyed) response.writeHead(200, { "content-type": "audio/wav", "content-length": sound.byteLength, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" }).end(sound);
    return true;
  }

  const route: Route = async (request, response, url, signedIn) => {
    const { pathname } = url;
    if (request.method !== "POST" || (pathname !== transcribePath && pathname !== speakPath)) return false;
    // A key is refused also when a session comes along with it.
    const caller = keyOf(request) === undefined ? signedIn() : undefined;
    if (!caller) return answer(response, 401, { problem: "Sign in first." });
    if (!sameOrigin(config, request) || request.headers["x-nh-request"] !== "1") return answer(response, 403, { problem: "That request did not come from this server's own page." });
    const { id } = caller.user, already = working.get(id) ?? 0;
    if (already >= mostAtOnce) return answer(response, 429, { problem: "Too much speech at once. Try again in a moment." });
    working.set(id, already + 1);
    const left = new AbortController();
    const leave = (): void => left.abort();
    response.once("close", leave);
    const signal = AbortSignal.any([left.signal, AbortSignal.timeout(patience)]);
    try {
      return pathname === transcribePath ? await hear(caller, request, response, url, signal) : await say(caller, request, response, signal);
    } catch (error) {
      if (error instanceof UserError) return answer(response, error.code === "invalid" ? 400 : 503, { problem: error.message });
      if (left.signal.aborted) return true;
      throw error;
    } finally {
      response.off("close", leave);
      const now = (working.get(id) ?? 1) - 1;
      if (now > 0) working.set(id, now); else working.delete(id);
    }
  };
  return Object.assign(route, { keepsNothing: [transcribePath, speakPath] });
}
