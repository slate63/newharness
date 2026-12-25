import { visiblePath } from "../conversation/history.ts";
import { RequestError } from "../protocol-client.ts";
import { explain } from "../state/calls.ts";
import { keepSpoken, sendSpoken } from "../state/drafts.ts";
import { openConversation } from "../state/open-conversation.ts";
import { preferences } from "../state/preferences.ts";
import { pageUsed } from "../state/presence.ts";
import { link, onLeft } from "../state/session.ts";
import { playWaiting, unlockSound } from "../state/sound.ts";
import { createStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { type Cut, Cutter } from "./cut.ts";
import { deviceVoice } from "./device-voice.ts";
import { finish as finishDictating, hear, loudness } from "./dictate.ts";
import { Interruption } from "./interrupt.ts";
import { certainPieces, guessLanguage, type Piece, piecesOf } from "./pieces.ts";
import { type Speaker, stop as stopReading } from "./player.ts";
import { record } from "./recorder.ts";
import { serverVoice } from "./server-voice.ts";
import { nextTalk, type TalkEvent, type TalkState } from "./talk.ts";
import { resample, toWav } from "./wav.ts";

/** Talking in a chat: listens, sends what was said, and speaks the answer while it is still being written. */

const words = strings.voice.talk;
const toneAfter = 2000;
const longestWait = 60_000;
/** A turn in which nobody spoke lasts this many seconds. */
const longestQuiet = 20;
/** A television never pauses. Then what was said so far is sent. */
const longestTurn = 120_000;
const mostBlanks = 3;
/** The end of the voice is still in the room, or on its way to a wireless loudspeaker, when the browser says that it is over. */
const echo = 300;

type Talk = {
  conversationId: string | null; state: TalkState;
  /** Waits for the browser to give the microphone. */
  starting: boolean;
  /** The last sentence, whoever said it. */
  last: string;
  /** Why it stopped, or what went wrong with the last turn. */
  problem: string;
};
const none: Talk = { conversationId: null, state: "ended", starting: false, last: "", problem: "" };
export const talk = createStore<Talk>(none);

/** What the person said, and how far its answer has been taken over. */
type Turn = { text: string; eventId: string | null; /** For each step of the answer, how many of its pieces were taken. */ taken: number[]; toned: boolean };
type Session = {
  id: string; leave: () => void;
  /** What was said goes in the order in which it was said, also when the program understands a later turn sooner. */
  sending: Promise<unknown>;
  /** The answer to this broke off, so going on asks again. */
  again: { text: string; parentId: string | null } | null;
};
let session: Session | null = null;
/** The one whose answer is awaited. */
let turn: Turn | null = null;
/** Of the answer, what is not spoken yet, with the piece being spoken first. */
let queue: Piece[] = [];
let speaker: Speaker = deviceVoice;
let language = "";
let blanks = 0;

/** Another number with every try to open the microphone and every end of one. */
let opening = 0;
let closeMicrophone: (() => void) | null = null;
let awake: WakeLockSentinel | null = null;
/** Another number with every piece and every stop, so that what an earlier piece still reports counts no more. */
let speech = 0;
/** Whether the voice can be heard at the moment. */
let sounding = false;
/** Listens for the person while the assistant speaks, if they chose that. */
let interruption: Interruption | null = null;
let toneTimer: ReturnType<typeof setTimeout> | undefined;
let waitTimer: ReturnType<typeof setTimeout> | undefined;

let cutter: Cutter | null = null;
let heard: Promise<string>[] = [];
let listensFrom = 0;

const voice = () => preferences.get().settings?.voice;
const hasCard = (): boolean => (openConversation.get().current?.pending.length ?? 0) > 0;
const tell = (problem: string): void => talk.set((now) => ({ ...now, problem }));
const isDisconnected = (error: unknown): boolean => error instanceof RequestError && error.code === "disconnected";

function step(event: TalkEvent): void {
  const before = talk.get().state;
  const state = nextTalk(before, event, { queued: queue.length, replying: turn !== null });
  if (state === before) {
    if (state === "speaking" && event === "spoken") speak();
    return;
  }
  clearTimeout(toneTimer);
  clearTimeout(waitTimer);
  if (before === "speaking" && event !== "spoken") hush();
  if (before === "listening") loudness.set({ level: 0 });
  talk.set((now) => ({ ...now, state }));
  if (state === "listening") listen(before === "speaking" ? echo : 0);
  else if (state === "thinking") wait();
  else if (state === "speaking") speak();
}

/** Stops everything and gives the microphone back. */
function halt(event: "hidden" | "card" | "failed" | "end", problem = ""): void {
  opening++;
  closeMicrophone?.();
  closeMicrophone = null;
  void awake?.release().catch(() => undefined);
  awake = null;
  talk.set((now) => ({ ...now, starting: false, problem }));
  step(event);
}

// Listening. Sound that comes in any other state is thrown away, so the voice is never taken for the person. Who chose to talk over it is listened for in `overheard`.

function listen(after = 0): void {
  interruption = null;
  cutter = null;
  heard = [];
  listensFrom = performance.now() + after;
}

function onSound(samples: Float32Array, rate: number): void {
  if (talk.get().state === "speaking") return overheard(samples, rate);
  const now = performance.now();
  if (talk.get().state !== "listening" || now < listensFrom) return;
  cutter ??= new Cutter(rate);
  const take = (cuts: Cut[]): void => {
    for (const cut of cuts) {
      const text = hear(toWav(resample(cut.samples, rate)));
      // Told when the turn is over.
      text.catch(() => undefined);
      heard.push(text);
    }
  };
  take(cutter.add(samples));
  loudness.set({ level: cutter.level });
  const hasSpoken = heard.length > 0 || cutter.hasSpeech;
  if (hasSpoken && (cutter.quietFor * 1000 >= (voice()?.pause ?? 900) || now - listensFrom > longestTurn)) {
    take(cutter.end());
    void understand(heard);
  } else if (!hasSpoken && cutter.quietFor >= longestQuiet) blank();
}

/** The sound goes nowhere unless it is somebody talking over the voice. Then it is the beginning of their turn. */
function overheard(samples: Float32Array, rate: number): void {
  if (!voice()?.interrupt) return;
  interruption ??= new Interruption(rate);
  const said = interruption.add(samples, sounding);
  if (!said) return;
  tap();
  listensFrom = performance.now();
  onSound(said, rate);
}

/** Speech models write such things for noise: "[BLANK_AUDIO]", "(music)", "...". */
const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text.replace(/\[[^\]]*\]|\([^)]*\)/g, ""));

/** A turn without a word. */
function blank(problem = ""): void {
  if (++blanks >= mostBlanks) {
    blanks = 0;
    return halt("failed", problem || words.hearNothing);
  }
  tell(problem);
  if (talk.get().state === "listening") listen();
  else step("nothing");
}

async function understand(parts: Promise<string>[]): Promise<void> {
  const mine = session;
  if (!mine) return;
  const asked: Turn = { text: "", eventId: null, taken: [], toned: false };
  turn = asked;
  tell("");
  step("said");
  // Whoever talks is there, also without touching anything.
  pageUsed();
  const work = mine.sending.then(async () => {
    let text: string;
    try { text = (await Promise.all(parts)).map((part) => part.trim()).filter(Boolean).join(" "); } catch (error) {
      if (turn !== asked) return;
      turn = null;
      if (isDisconnected(error)) return halt("failed", words.connectionLost);
      if (talk.get().state === "thinking") blank(words.because(words.notUnderstood, error instanceof Error ? error.message : ""));
      return;
    }
    if (!hasWords(text)) {
      if (turn !== asked) return;
      turn = null;
      if (talk.get().state === "thinking") blank();
      return;
    }
    // Ended meanwhile. It is not sent any more, but not lost either.
    if (session !== mine) return keepSpoken(mine.id, text);
    blanks = 0;
    await ask(mine, asked, text);
  });
  mine.sending = work.catch(() => undefined);
  await mine.sending;
}

async function ask(mine: Session, asked: Turn, text: string, parentId?: string | null): Promise<void> {
  asked.text = text;
  if (turn === asked) talk.set((now) => ({ ...now, last: text }));
  try { asked.eventId = await sendSpoken(mine.id, text, parentId); } catch (error) {
    if (session !== mine) return;
    if (turn === asked) turn = null;
    if (parentId !== undefined) mine.again = { text, parentId };
    return halt("failed", isDisconnected(error) ? words.connectionLost : explain(error));
  }
  if (session === mine) follow();
}

// Waiting for the answer.

function wait(): void {
  const asked = turn;
  if (asked && !asked.toned) toneTimer = setTimeout(() => { asked.toned = true; void playWaiting(); }, toneAfter);
  waitTimer = setTimeout(() => {
    turn = null;
    halt("failed", words.takesLong);
  }, longestWait);
}

/** Takes over what the answer has got so far. */
function follow(): void {
  const { current } = openConversation.get();
  const asked = turn;
  if (!asked?.eventId || !current) return;
  const path = visiblePath(current.events, current.head);
  const at = path.findIndex(({ id }) => id === asked.eventId);
  if (at < 0) return;
  const rest = path.slice(at + 1);
  const next = rest.findIndex(({ kind }) => kind === "user");
  const steps = (next < 0 ? rest : rest.slice(0, next)).flatMap((event) => (event.kind === "assistant" ? [event.body] : []));
  const partial = next < 0 ? (current.partial?.text ?? "") : "";
  const last = steps.at(-1);
  if (last?.finish === "failed") {
    turn = null;
    queue = [];
    if (session) session.again = { text: asked.text, parentId: path[at]?.parentId ?? null };
    return halt("failed", words.because(words.replyFailed, last.problem ?? ""));
  }

  const before = queue.length;
  const take = (index: number, pieces: Piece[], whole: boolean): void => {
    queue.push(...pieces.slice(asked.taken[index] ?? 0));
    asked.taken[index] = whole ? Number.POSITIVE_INFINITY : Math.max(asked.taken[index] ?? 0, pieces.length);
  };
  steps.forEach(({ text }, index) => { if (asked.taken[index] !== Number.POSITIVE_INFINITY) take(index, piecesOf(text), true); });
  if (partial) take(steps.length, certainPieces(partial), false);
  if (queue.length > before) {
    const answer = [...steps.map(({ text }) => text), partial].join(" ");
    language = (voice()?.language ?? guessLanguage(answer) ?? guessLanguage(asked.text) ?? language) || document.documentElement.lang;
  }
  const isOver = next >= 0 || (last !== undefined && last.finish !== "tools");
  if (isOver) turn = null;
  if (queue.length > before) {
    step("sentence");
    prepareNext();
  }
  if (isOver) step("finished");
}

// Speaking.

const prepareNext = (): void => { if (talk.get().state === "speaking" && queue[1]) speaker.prepare?.(queue[1]); };

function speak(): void {
  const mine = ++speech;
  const [piece] = queue;
  if (!piece) return;
  talk.set((now) => ({ ...now, last: piece.text }));
  const onStart = (): void => { if (mine === speech) sounding = true; };
  speaker.say(piece, { language, voice: voice()?.voice ?? "", speed: voice()?.speed ?? 1, onStart }).then(
    () => {
      if (mine !== speech) return;
      sounding = false;
      queue.shift();
      step("spoken");
    },
    (error: unknown) => {
      if (mine !== speech) return;
      const { silent, stopped } = strings.voice;
      const problem = error instanceof Error ? error.message : String(error);
      // Those two speak of a button that is not here.
      halt("failed", problem === silent || problem === stopped ? words.voiceStopped : problem);
    },
  );
  prepareNext();
}
function hush(): void {
  speech++;
  sounding = false;
  speaker.stop();
}

// What the person does.

/** Has to be called in the press itself, because browsers give the microphone and allow sound only then. */
export async function begin(id: string): Promise<void> {
  end();
  finishDictating();
  stopReading();
  const onVisibility = (): void => { if (document.hidden) pause(); };
  document.addEventListener("visibilitychange", onVisibility);
  addEventListener("pagehide", pause);
  const leaves = [openConversation.subscribe(changed), link.subscribe(() => { if (link.get().status !== "open" && isActive()) halt("failed", words.connectionLost); })];
  session = {
    id, sending: Promise.resolve(), again: null,
    leave() {
      document.removeEventListener("visibilitychange", onVisibility);
      removeEventListener("pagehide", pause);
      for (const leave of leaves) leave();
    },
  };
  talk.set({ ...none, conversationId: id, state: "paused" });
  await goOn();
}
const isActive = (): boolean => talk.get().starting || !["paused", "ended"].includes(talk.get().state);

function changed(): void {
  const { current } = openConversation.get();
  if (current?.id !== session?.id || current?.status === "gone") return end();
  if (hasCard()) {
    if (talk.get().problem !== words.needDecision) halt("card", words.needDecision);
  } else if (talk.get().problem === words.needDecision) tell("");
  follow();
}

async function goOn(): Promise<void> {
  const mine = session;
  if (!mine || talk.get().starting) return;
  if (link.get().status !== "open") return tell(words.connectionLost);
  if (hasCard()) return tell(words.needDecision);
  speaker = voice()?.readWith === "server" ? serverVoice : deviceVoice;
  speaker.unlock?.();
  unlockSound();
  talk.set((now) => ({ ...now, starting: true, problem: "" }));
  const mineToOpen = ++opening;
  try {
    const close = await record(onSound, () => { if (mineToOpen === opening) halt("failed", strings.voice.microphoneFailed); });
    // Paused or ended while the browser was still asking.
    if (mineToOpen !== opening) return close();
    closeMicrophone = close;
  } catch (error) {
    if (mineToOpen === opening) halt("failed", error instanceof Error ? error.message : String(error));
    return;
  }
  talk.set((now) => ({ ...now, starting: false }));
  void stayAwake(mineToOpen);
  const { again } = mine;
  mine.again = null;
  if (again) {
    const asked: Turn = { text: again.text, eventId: null, taken: [], toned: false };
    turn = asked;
    void ask(mine, asked, again.text, again.parentId);
  }
  step("tap");
}

/** Not every browser can, and one that saves power may refuse. */
async function stayAwake(mine: number): Promise<void> {
  if (!("wakeLock" in navigator)) return;
  const lock = await navigator.wakeLock.request("screen").catch(() => null);
  if (mine === opening) awake = lock;
  else void lock?.release().catch(() => undefined);
}

export function pause(): void {
  if (isActive()) halt("hidden");
}
/** Goes on after a pause. While it thinks or speaks, it listens instead, and the rest of the answer stays in the chat. */
export function tap(): void {
  const { state } = talk.get();
  if (state === "paused") return void goOn();
  if (state !== "thinking" && state !== "speaking") return;
  turn = null;
  queue = [];
  step("tap");
}
export function end(): void {
  const mine = session;
  if (!mine) return;
  mine.leave();
  session = null;
  turn = null;
  queue = [];
  blanks = 0;
  language = "";
  halt("end");
  interruption = null;
  cutter = null;
  heard = [];
  talk.set(none);
}

onLeft(end);
