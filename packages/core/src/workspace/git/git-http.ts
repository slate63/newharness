import type { Fetch } from "@newharness/runtime";
import { UserError } from "../../errors.ts";
import { problemOf } from "../../git-hosts/request.ts";
import type { GitPlace } from "./git-work.ts";

/** What the built-in git may want of the host: what is there, and then to exchange objects. It names no address and never sees the sign-in. */
export type GitStep = "refs" | "pack";
export type GitService = "upload" | "receive";
export type GitRequest = (step: GitStep, service: GitService, body: Uint8Array, signal: AbortSignal) => Promise<Uint8Array>;

/** As much as one answer may hold, and as much as is sent at once. */
export const mostGitBytes = 200_000_000;
const redirects = [301, 302, 303, 307, 308];
const refusedSignIn = "The git host refused the username or token.";

/** Where a sign-in for a whole host is used: some hosts lead on from an address without `.git`, and nothing but this address is to see it. */
export function ownAddress(origin: URL): string {
  const path = origin.pathname.replace(/\/+$/, "");
  return `${origin.origin}${path}${path.endsWith(".git") || origin.search || origin.hash ? "" : ".git"}`;
}

/** The requests of one piece of work, to one repository. The first may be led on once, within the same scheme, host and port, and what follows goes there too. */
export function gitRequests({ origin, credential }: Pick<GitPlace, "credential"> & { origin: URL }, { fetch, agent, tooLarge }: { fetch: Fetch; agent: string; tooLarge: string }): GitRequest {
  const ofHost = credential()?.ofHost === true;
  let base = ofHost ? ownAddress(origin) : `${origin.origin}${origin.pathname.replace(/\/+$/, "")}`;
  let isFirst = true;
  const movedOn = () => new UserError("unavailable", `The git host sends this repository on to another address${credential() ? `, and your sign-in is only for ${origin.origin}` : ""}. Clone it again from its new address.`);
  return async (step, service, body, signal) => {
    const [name, ending] = [`git-${service}-pack`, "/info/refs"];
    const mayLeadOn = isFirst && step === "refs" && !ofHost;
    isFirst = false;
    if (body.length > mostGitBytes) throw new UserError("unavailable", tooLarge);
    const signIn = credential();
    const send = (address: string) => fetch(address, {
      method: step === "refs" ? "GET" : "POST", signal,
      headers: {
        // Some hosts answer only to what looks like git. A connection that is kept would stay open after the host is closed again.
        "user-agent": `git/2.0 (${agent})`, connection: "close", accept: step === "refs" ? "*/*" : `application/x-${name}-result`, ...(step === "refs" ? {} : { "content-type": `application/x-${name}-request` }),
        ...(signIn ? { authorization: `Basic ${Buffer.from(`${signIn.username}:${signIn.password}`).toString("base64")}` } : {}),
      },
      ...(step === "refs" ? {} : { body: body as Uint8Array<ArrayBuffer> }),
    });
    const letGo = (response: Response) => { response.body?.cancel().catch(() => { /* It had ended already. */ }); };
    try {
      let response = await send(step === "refs" ? `${base}${ending}?service=${name}` : `${base}/${name}`);
      if (redirects.includes(response.status)) {
        letGo(response);
        const next = URL.parse(response.headers.get("location") ?? "", `${base}${ending}`);
        if (!mayLeadOn || !next || next.origin !== origin.origin || next.username || next.password || !next.pathname.endsWith(ending) || next.search !== `?service=${name}`) throw movedOn();
        base = `${next.origin}${next.pathname.slice(0, -ending.length)}`;
        response = await send(next.href);
        if (redirects.includes(response.status)) { letGo(response); throw movedOn(); }
      }
      const { status, headers } = response;
      const kind = headers.get("content-type")?.split(";")[0]?.trim();
      const wanted = `application/x-${name}-${step === "refs" ? "advertisement" : "result"}`;
      if (status !== 200 || kind !== wanted) {
        letGo(response);
        throw new UserError("unavailable", status === 401 || status === 403 ? refusedSignIn : status === 404 ? `Git said: fatal: repository '${origin.href}' not found` : status === 200 ? `There is no git repository at ${origin.href}.` : `${origin.hostname} answered with an error (${status}).`);
      }
      const parts: Uint8Array[] = [];
      let size = 0;
      const reader = response.body?.getReader();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        // Counted while it comes. What an answer says about its own length is not believed.
        size += value.length;
        if (size > mostGitBytes) { reader.cancel().catch(() => { /* It had ended already. */ }); throw new UserError("unavailable", tooLarge); }
        parts.push(value);
      }
      return Buffer.concat(parts, size);
    } catch (error) { throw signal.aborted ? new UserError("unavailable", "This was stopped.") : problemOf(error, origin.hostname); }
  };
}
