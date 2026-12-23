import { preferences } from "../state/preferences.ts";
import { onLeft } from "../state/session.ts";
import { createStore } from "../state/store.ts";
import { deviceVoice } from "./device-voice.ts";
import { guessLanguage, type Piece, piecesOf } from "./pieces.ts";

/** Reads a reply aloud, one piece after the other. What says a piece is a `Speaker`. */

export type Speaker = {
  /** Done when the piece has been said. Fails with words for the person. */
  say: (piece: Piece, options: { language: string; voice: string; speed: number }) => Promise<void>;
  prepare?: (piece: Piece) => void;
  /** Leaves nothing in the queue. */
  stop: () => void;
};

type Player = { /** The step being read, not the whole reply. */ eventId: string | null; block: number; state: "off" | "reading" | "paused"; problem: string };
const off: Player = { eventId: null, block: 0, state: "off", problem: "" };
export const player = createStore<Player>(off);
/** Whether the page moves along with what is read. A person who scrolls ends it. */
export const following = createStore<{ on: boolean }>({ on: true });

const speaker: Speaker = deviceVoice;
let pieces: (Piece & { eventId: string })[] = [];
let at = 0;
let language = "";
/** Another number with every start and every stop, so that what an earlier piece still reports counts no more. */
let run = 0;

function hush(): number {
  speaker.stop();
  return ++run;
}

/** Has to reach the speaker without waiting for anything: phones allow sound only in the press itself. */
function say(): void {
  const mine = hush();
  const piece = pieces[at];
  if (!piece) return end();
  player.set({ eventId: piece.eventId, block: piece.block, state: "reading", problem: "" });
  const { voice = "", speed = 1 } = preferences.get().settings?.voice ?? {};
  speaker.say(piece, { language, voice, speed }).then(
    () => {
      if (mine !== run) return;
      at++;
      say();
    },
    (error: unknown) => {
      if (mine === run) end(error instanceof Error ? error.message : String(error));
    },
  );
}

function end(problem = ""): void {
  hush();
  pieces = [];
  player.set({ ...off, problem });
}

/** Reads the texts of a reply, one part for each step that has one. What was being read stops. */
export function read(parts: { eventId: string; text: string }[]): void {
  pieces = parts.flatMap(({ eventId, text }) => piecesOf(text).map((piece) => ({ ...piece, eventId })));
  at = 0;
  language = preferences.get().settings?.voice.language ?? guessLanguage(pieces.map(({ text }) => text).join(" ")) ?? document.documentElement.lang;
  following.set({ on: true });
  say();
}

/** Really pausing fails on Android, so the piece begins again afterwards. */
export function pause(): void {
  if (player.get().state !== "reading") return;
  hush();
  player.set((now) => ({ ...now, state: "paused" }));
}
export function goOn(): void {
  if (player.get().state === "paused") say();
}

function moveTo(place: number): void {
  const { state } = player.get();
  if (state === "off") return;
  at = Math.max(place, 0);
  following.set({ on: true });
  const piece = pieces[at];
  if (state === "reading" || !piece) say();
  else player.set((now) => ({ ...now, eventId: piece.eventId, block: piece.block }));
}
export const next = (): void => moveTo(at + 1);
export const back = (): void => moveTo(at - 1);
/** Begins the piece again, so that another speed is heard at once. */
export function sayAgain(): void {
  if (player.get().state === "reading") say();
}
export const stop = (): void => end();

onLeft(stop);
