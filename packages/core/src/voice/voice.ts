import type { Result } from "@newharness/protocol";
import { listVoices, ModelError, speak, transcribe } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import type { ResolvedModel } from "../models/connections.ts";
import { priority } from "../models/queue.ts";
import type { Services } from "../server/services.ts";
import { quietWav } from "./wav.ts";

type Role = "transcription" | "speech";
/** For programs that name no voices but want one. It is the first that the usual interface for speech names. */
const usualVoice = "alloy";
const voicesFor = 10 * 60_000;
/** The page waits for the state, so a program that does not answer must not hold it up. */
const patienceForVoices = 4000;
const testWords = "This is a short test of the voice.";

/**
 * Turns sound into text and text into sound with the models in these two roles. Neither the sound nor the words are ever written down:
 * no file, no row, no line in the log. So nothing here may put them into an error that is not a `UserError`, because others are logged.
 */
export class Voice {
  readonly #s: Pick<Services, "connections" | "engine">;
  /** What each program said its voices are. */
  readonly #voices = new Map<string, { at: number; names: string[] }>();
  constructor(services: Pick<Services, "connections" | "engine">) { this.#s = services; }

  /** What is chosen for this role, if it can be used now. */
  #chosen(userId: string, role: Role): { model: string; machine: string } | undefined {
    const ref = this.#s.connections.roles()[role];
    const connection = ref && this.#s.connections.list(userId).find(({ id }) => id === ref.connectionId);
    return ref && connection?.enabled ? { model: ref.model, machine: connection.machine } : undefined;
  }
  async #model(userId: string, role: Role): Promise<{ model: ResolvedModel; machine: string }> {
    const ref = this.#s.connections.roles()[role], chosen = this.#chosen(userId, role);
    if (!ref || !chosen) throw new UserError("unavailable", role === "speech" ? "No model for speaking is chosen on this server." : "No model for listening is chosen on this server.");
    return { model: await this.#s.connections.resolve(userId, ref), machine: chosen.machine };
  }

  async status(userId: string): Promise<Result<"voice.status">> {
    const none = { available: false, model: "", machine: "" };
    const [listen, says] = [this.#chosen(userId, "transcription"), this.#chosen(userId, "speech")];
    return { listen: listen ? { available: true, ...listen } : none, speak: { ...(says ? { available: true, ...says } : none), voices: says ? await this.#namesOf(userId) : [] } };
  }
  async #namesOf(userId: string): Promise<string[]> {
    const { model } = await this.#model(userId, "speech");
    const key = `${model.ref.connectionId} ${model.endpoint.baseUrl} ${model.ref.model}`;
    const known = this.#voices.get(key);
    if (known && Date.now() - known.at < voicesFor) return known.names;
    const asking = listVoices(model.endpoint).then((names) => {
      // Of programs that were chosen before, nothing is kept.
      this.#voices.clear();
      this.#voices.set(key, { at: Date.now(), names });
      return names;
    }, () => []);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), patienceForVoices); });
    try { return await Promise.race([asking, late]); } finally { clearTimeout(timer); }
  }

  /** Has a queue of its own, so that speech does not wait for a reply that is being written on the same machine. */
  async #ask<T>(userId: string, role: Role, signal: AbortSignal, work: (model: ResolvedModel) => Promise<T>): Promise<T> {
    const { model, machine } = await this.#model(userId, role);
    try {
      const lease = await this.#s.engine.queue(`voice:${model.queueKey}`).acquire(userId, priority.interactive, signal);
      try { return await work(model); } finally { lease.release(); }
    } catch (error) {
      if (error instanceof ModelError && error.code === "refused") throw new UserError("unavailable", error.message);
      if (signal.aborted || error instanceof ModelError) throw new UserError("unavailable", `The speech program at ${machine} does not answer.`);
      throw error;
    }
  }
  transcribe(userId: string, wav: Uint8Array, language: string | undefined, signal: AbortSignal): Promise<string> {
    return this.#ask(userId, "transcription", signal, ({ endpoint }) => transcribe(endpoint, wav, { ...(language ? { language } : {}), signal }));
  }
  async speak(userId: string, input: { text: string; voice: string; speed: number }, signal: AbortSignal): Promise<Uint8Array> {
    const voice = input.voice || (await this.#namesOf(userId))[0] || usualVoice;
    return this.#ask(userId, "speech", signal, ({ endpoint }) => speak(endpoint, { ...input, voice, signal }));
  }

  /** Has the one model say a sentence and the other write down what it hears. With one of the two alone, that one is asked. */
  async test(userId: string, signal: AbortSignal): Promise<Result<"voice.test">> {
    const result = { spoken: false, heard: "", speakMs: 0, listenMs: 0, problem: "" };
    if (!this.#chosen(userId, "speech") && !this.#chosen(userId, "transcription")) return { ...result, problem: "No model for speech is chosen." };
    const timed = async <T>(work: () => Promise<T>): Promise<[T, number]> => { const from = performance.now(); return [await work(), Math.round(performance.now() - from)]; };
    try {
      let sound = quietWav(1);
      if (this.#chosen(userId, "speech")) {
        [sound, result.speakMs] = await timed(() => this.speak(userId, { text: testWords, voice: "", speed: 1 }, signal));
        result.spoken = true;
      }
      if (this.#chosen(userId, "transcription")) {
        const [heard, ms] = await timed(() => this.transcribe(userId, sound, result.spoken ? "en" : undefined, signal));
        // A model may invent words for silence, and those say nothing.
        Object.assign(result, { heard: result.spoken ? heard.slice(0, 500) : "", listenMs: ms });
      }
      return result;
    } catch (error) {
      if (error instanceof UserError) return { ...result, problem: error.message };
      throw error;
    }
  }
}
