import { changeDraft, draftOf, drafts } from "../state/drafts.ts";
import { preferences } from "../state/preferences.ts";
import { onLeft } from "../state/session.ts";
import { createStore } from "../state/store.ts";
import { sendSound } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { type Cut, Cutter } from "./cut.ts";
import { deviceListens, listenOnDevice, spokenLanguage } from "./device-listen.ts";
import { record } from "./recorder.ts";
import { resample, toWav } from "./wav.ts";

/** Writes what the person says into the message box, piece by piece. The sound is only ever in memory, and nothing is sent by itself. */

const words = strings.voice;
const mostOnTheWay = 2;
const mostWaiting = 8;
const mostQuiet = 60;
const longest = 30 * 60_000;
const longestEnding = 5000;

type Dictation = {
  draftId: string | null;
  /** `writing`: nobody listens any more, but not everything said is written yet. */
  state: "off" | "starting" | "listening" | "writing";
  since: number; problem: string;
  /** Where the next words go, and how often some were put in. */
  caret: number; written: number;
};
const off: Dictation = { draftId: null, state: "off", since: 0, problem: "", caret: 0, written: 0 };
export const dictation = createStore<Dictation>(off);
/** How loud it is, from 0 to 1. Apart from the rest, because it changes all the time. */
export const loudness = createStore<{ level: number }>({ level: 0 });
/** Pieces that were not understood. A mark with the same number stands for each in the text. */
type Failed = { number: number; draftId: string; wav: Uint8Array<ArrayBuffer> };
export const failures = createStore<Failed[]>([]);
let nextMark = 1;

type Outcome = { text: string } | { wav: Uint8Array<ArrayBuffer> };
/** One recording. A later one never hears of an earlier one's answers. */
type Run = {
  draftId: string; stop: (() => void) | null; cutter: Cutter | null;
  /** The device itself still turns something into text. */
  hearing: boolean;
  waiting: { number: number; wav: Uint8Array<ArrayBuffer> }[]; onTheWay: number;
  /** Answers come in any order and are put in by number. */
  done: Map<number, Outcome>; next: number; whenWritten: (() => void)[];
};
let run: Run | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Where the person put the cursor meanwhile. */
export const moveCaret = (draftId: string, caret: number): void => { if (dictation.get().draftId === draftId) dictation.set((now) => ({ ...now, caret })); };

function put(draftId: string, text: string): void {
  if (!text) return;
  const { caret, draftId: current } = dictation.get();
  const whole = draftOf(drafts.get(), draftId).text;
  const at = current === draftId ? Math.min(caret, whole.length) : whole.length;
  const before = whole.slice(0, at), after = whole.slice(at);
  const added = `${before && !/\s$/.test(before) ? " " : ""}${text}${after && !/^[\s.,;:!?)]/.test(after) ? " " : ""}`;
  changeDraft(draftId, (draft) => ({ ...draft, text: before + added + after }));
  dictation.set((now) => ({ ...now, caret: at + added.length, written: now.written + 1 }));
}

/** Tried once more before it is given up. */
export const hear = async (wav: Uint8Array<ArrayBuffer>): Promise<string> => {
  const language = preferences.get().settings?.voice.language ?? null;
  return sendSound(wav, language).catch(() => sendSound(wav, language));
};

function work(mine: Run): void {
  while (mine.onTheWay < mostOnTheWay) {
    const piece = mine.waiting.shift();
    if (!piece) break;
    mine.onTheWay++;
    void hear(piece.wav).then((text): Outcome => ({ text }), (error: unknown): Outcome => {
      if (run === mine) finish(words.keptSoFar(error instanceof Error && error.message ? error.message : strings.connection.blocked));
      return { wav: piece.wav };
    }).then((outcome) => {
      mine.onTheWay--;
      if (run !== mine) return;
      mine.done.set(piece.number, outcome);
      for (let next = mine.done.get(mine.next); next; next = mine.done.get(mine.next)) {
        mine.done.delete(mine.next++);
        if ("text" in next) put(mine.draftId, next.text);
        else {
          const number = nextMark++;
          const { wav } = next;
          failures.set((all) => [...all, { number, draftId: mine.draftId, wav }]);
          put(mine.draftId, words.mark(number));
        }
      }
      work(mine);
    });
  }
  settle(mine);
}
function settle(mine: Run): void {
  if (run !== mine || mine.stop || mine.hearing || mine.waiting.length > 0 || mine.onTheWay > 0 || dictation.get().state !== "writing") return;
  run = null;
  dictation.set((now) => ({ ...now, state: "off" }));
  for (const tell of mine.whenWritten) tell();
}

function take(mine: Run, cuts: Cut[], rate: number): void {
  for (const { number, samples } of cuts) mine.waiting.push({ number, wav: toWav(resample(samples, rate)) });
  work(mine);
}

/** Begins in the press itself. What was said before is still written. */
export async function dictate(draftId: string, caret: number, how: "server" | "device"): Promise<void> {
  if (dictation.get().state !== "off") return;
  const mine: Run = { draftId, stop: null, cutter: null, hearing: how === "device", waiting: [], onTheWay: 0, done: new Map(), next: 1, whenWritten: [] };
  run = mine;
  dictation.set((now) => ({ ...off, draftId, caret, state: "starting", written: now.written }));
  let rate = 0;
  const listenHere = async (): Promise<() => void> => {
    const language = spokenLanguage(preferences.get().settings?.voice.language);
    if (!(await deviceListens(language))) throw new Error(words.noDevice);
    return listenOnDevice(language, (text) => { if (run === mine) put(draftId, text); }, (problem) => {
      if (run !== mine) return;
      mine.stop = null;
      mine.hearing = false;
      finish(problem);
      settle(mine);
    });
  };
  const onSound = (samples: Float32Array, from: number): void => {
    if (run !== mine || dictation.get().state !== "listening") return;
    rate = from;
    mine.cutter ??= new Cutter(from);
    const cuts = mine.cutter.add(samples);
    loudness.set({ level: mine.cutter.level });
    take(mine, cuts, from);
    if (mine.waiting.length > mostWaiting) finish(words.tooSlow);
    else if (mine.cutter.quietFor >= mostQuiet) finish(words.quiet);
  };
  try {
    const stop = how === "server"
      ? await record(onSound, () => { if (run === mine) finish(words.microphoneFailed); })
      : await listenHere();
    // Stopped while the browser was still asking.
    if (run !== mine || dictation.get().state !== "starting") return stop();
    mine.stop = () => {
      stop();
      // A browser that never says that it is done must not hold up the message.
      if (mine.hearing) setTimeout(() => { mine.hearing = false; settle(mine); }, longestEnding);
      if (mine.cutter) take(mine, mine.cutter.end(), rate);
    };
    dictation.set((now) => ({ ...now, state: "listening", since: Date.now() }));
    timer = setTimeout(() => { if (run === mine) finish(words.longest); }, longest);
  } catch (error) {
    if (run !== mine) return;
    run = null;
    dictation.set((now) => ({ ...now, state: "off", problem: error instanceof Error ? error.message : String(error) }));
  }
}

/** Stops listening. What was said is still written. */
export function finish(problem = ""): void {
  const mine = run;
  if (!mine) return;
  if (problem) dictation.set((now) => ({ ...now, problem }));
  if (dictation.get().state === "writing") return;
  clearTimeout(timer);
  const { stop } = mine;
  mine.stop = null;
  loudness.set({ level: 0 });
  dictation.set((now) => ({ ...now, state: "writing" }));
  stop?.();
  settle(mine);
}
/** Stops listening and waits until all is written. True when nothing went wrong on the way. */
export async function finishAll(): Promise<boolean> {
  const mine = run, before = failures.get().length;
  if (!mine) return true;
  const written = new Promise<void>((resolve) => { mine.whenWritten.push(resolve); });
  finish();
  await written;
  return failures.get().length === before && dictation.get().problem === "";
}
export const closeProblem = (): void => dictation.set((now) => ({ ...now, problem: "" }));

const without = (numbers: number[]): void => failures.set((all) => all.filter(({ number }) => !numbers.includes(number)));
/** Sends what was not understood again. Where the person took the mark out of the text, the sound goes too. */
export async function tryAgain(draftId: string): Promise<void> {
  closeProblem();
  for (const { number, wav } of failures.get().filter((each) => each.draftId === draftId)) {
    const mark = words.mark(number);
    if (draftOf(drafts.get(), draftId).text.includes(mark)) {
      try {
        const text = await hear(wav);
        const at = draftOf(drafts.get(), draftId).text.indexOf(mark);
        changeDraft(draftId, (draft) => ({ ...draft, text: draft.text.replace(mark, () => text) }));
        // The cursor stays where it was among the words, so that the next ones go there too.
        if (at >= 0) dictation.set((now) => {
          const caret = now.draftId !== draftId ? at + text.length : now.caret >= at + mark.length ? now.caret + text.length - mark.length : now.caret;
          return { ...now, draftId, caret, written: now.written + 1 };
        });
      } catch (error) {
        return dictation.set((now) => ({ ...now, draftId, problem: words.keptSoFar(error instanceof Error && error.message ? error.message : strings.connection.blocked) }));
      }
    }
    without([number]);
  }
}
/** Before a message goes: the marks are left out, and their sound is dropped. */
export function dropMarks(draftId: string): void {
  const mine = failures.get().filter((each) => each.draftId === draftId);
  if (mine.length === 0) return;
  changeDraft(draftId, (draft) => ({ ...draft, text: mine.reduce((text, { number }) => text.replace(` ${words.mark(number)}`, "").replace(words.mark(number), ""), draft.text) }));
  without(mine.map(({ number }) => number));
}

document.addEventListener("visibilitychange", () => { if (document.hidden) finish(); });
onLeft(() => {
  const mine = run;
  run = null;
  clearTimeout(timer);
  // Without the run, nothing it still hears is sent.
  if (mine) {
    mine.cutter = null;
    mine.waiting = [];
    mine.stop?.();
  }
  loudness.set({ level: 0 });
  failures.set([]);
  dictation.set(off);
});
