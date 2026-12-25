import { fetchSpeech } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import type { Piece } from "./pieces.ts";
import type { Speaker } from "./player.ts";
import { toWav } from "./wav.ts";

/** Speaks with the model that the server has for it. One piece is fetched ahead, never more. */

const words = strings.voice;

let element: HTMLAudioElement | null = null;
/** Phones let an element make sound only once it was played in a press. So there is one, and it first plays nothing at all. */
function unlocked(): HTMLAudioElement {
  if (element) return element;
  element = new Audio();
  const nothing = URL.createObjectURL(new Blob([toWav(new Float32Array(160))], { type: "audio/wav" }));
  element.src = nothing;
  element.play().catch(() => undefined).finally(() => URL.revokeObjectURL(nothing));
  return element;
}

type Fetched = { piece: Piece; voice: string; sound: Promise<Blob>; abort: AbortController };
let ahead: Fetched | null = null;
/** What is being fetched to be said now, and what ends saying it. */
let current: { abort: AbortController; end: () => void } | null = null;
let lastVoice = "";

function get(piece: Piece, voice: string): Fetched {
  const abort = new AbortController();
  const sound = fetchSpeech(piece.text, voice, abort.signal);
  // Told when the piece is said, if it ever is.
  sound.catch(() => undefined);
  return { piece, voice, sound, abort };
}
const problemOf = (error: unknown): Error => new Error(words.serverStopped(error instanceof Error && error.message ? error.message : strings.connection.blocked));

export const serverVoice: Speaker = {
  async say(piece, { voice, onStart }) {
    const audio = unlocked();
    lastVoice = voice;
    const fetched = ahead?.piece === piece && ahead.voice === voice ? ahead : get(piece, voice);
    if (ahead !== fetched) ahead?.abort.abort();
    ahead = null;
    let end = (): void => undefined;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const mine = { abort: fetched.abort, end };
    current = mine;
    let sound: Blob;
    try { sound = await fetched.sound; } catch (error) {
      if (current !== mine) return;
      current = null;
      throw problemOf(error);
    }
    if (current !== mine) return;
    const address = URL.createObjectURL(sound);
    try {
      await new Promise<void>((resolve, reject) => {
        void ended.then(resolve);
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error(words.serverStopped(words.unplayable)));
        audio.onplaying = () => { if (current === mine) onStart?.(); };
        audio.src = address;
        audio.play().catch((error: unknown) => { if (current === mine) reject(new Error(error instanceof DOMException && error.name === "NotAllowedError" ? words.silent : words.serverStopped(words.unplayable))); });
      });
    } finally {
      URL.revokeObjectURL(address);
      if (current === mine) current = null;
    }
  },
  unlock() { unlocked(); },
  prepare(piece) {
    if (ahead?.piece === piece) return;
    ahead?.abort.abort();
    ahead = get(piece, lastVoice);
  },
  stop() {
    ahead?.abort.abort();
    ahead = null;
    const mine = current;
    current = null;
    mine?.abort.abort();
    mine?.end();
    if (element) {
      element.onended = element.onerror = element.onplaying = null;
      element.pause();
    }
  },
};
