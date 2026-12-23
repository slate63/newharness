import { applyChanges, type TextChange } from "@newharness/documents";
import { changesBetween, onlyChange, rebase } from "../editor/rebase.ts";
import { RequestError } from "../protocol-client.ts";
import { explain } from "../state/calls.ts";

/** A text as the server has it. */
export type Kept = { text: string; hash: string };
export type Newest = Kept & { by: "model" | "user" };
/** What was typed and is not saved. `hash` is that of the text it began from, and `back` is what leads from `text` to it. */
export type Draft = { text: string; hash: string; back: TextChange | null };
/** `clash` is the first line where somebody else changed the same one, until the person has seen it. */
export type SaveState = { status: "saved" | "saving" | "offline" | "refused" | "gone"; problem: string; clash: { line: number; by: Newest["by"] } | null };

type Ways = {
  /** Saves one change of the text with this hash, and gives the new hash. */
  send: (baseHash: string, change: TextChange) => Promise<string>;
  load: () => Promise<Newest>;
  /** Keeps the draft for after a reload. Null once everything is saved. */
  hold: (draft: Draft | null) => void;
  /** Told of every new state, with what has to be brought into the editor. */
  changed: (changes: TextChange[]) => void;
};
export type Saver = {
  text: () => string;
  state: () => SaveState;
  isUnsaved: () => boolean;
  change: (changes: TextChange[]) => void;
  /** Saves now what is there now. It never fails: how it went is in the state. */
  flush: () => Promise<void>;
  /** Fetches the newest text as well, for example when the connection is back. */
  look: () => Promise<void>;
  /** Somebody saved a version with this hash, perhaps this saver itself. */
  news: (hash: string) => void;
  clashSeen: () => void;
  stop: () => void;
};

const rest = 1_500;
const longest = 10_000;
const mostTries = 5;

/** Saves a text by itself while it is typed. `text` is what the person has already, when that is more than what is saved. */
export function createSaver(kept: Kept, { send, load, hold, changed }: Ways, text = kept.text): Saver {
  let base = kept;
  let state: SaveState = { status: "saved", problem: "", clash: null };
  /** Texts that were sent and never answered. The server may have them. */
  let unanswered: string[] = [];
  let heard: string | null = null;
  /** What the work still has to do: save the text of this moment, or fetch the newest one. */
  let isDue = false;
  let isStale = false;
  let work: Promise<void> | null = null;
  let resting: ReturnType<typeof setTimeout> | undefined;
  let waiting: ReturnType<typeof setTimeout> | undefined;

  const isSaved = (): boolean => text === base.text && unanswered.length === 0;
  const become = (next: Partial<SaveState>, changes: TextChange[] = []): void => { state = { ...state, ...next }; changed(changes); };
  const keep = (): void => hold(isSaved() ? null : { text, hash: base.hash, back: onlyChange(text, base.text) });
  const stop = (): void => { clearTimeout(resting); clearTimeout(waiting); waiting = undefined; };
  const later = (): void => {
    clearTimeout(resting);
    resting = setTimeout(() => void flush(), rest);
    waiting ??= setTimeout(() => void flush(), longest);
  };

  /** Moves what is not saved over the newest text. */
  function join({ by, ...newest }: Newest): void {
    let changes: TextChange[] = [];
    let { clash } = state;
    // The answer was lost and not the text, so what was typed since fits it as it is.
    if (!unanswered.includes(newest.text)) {
      const mine = onlyChange(base.text, text);
      const moved = rebase(base.text, mine ? [mine] : [], newest.text);
      const joined = applyChanges(newest.text, moved.changes);
      changes = changesBetween(text, joined);
      text = joined;
      if (moved.clash !== null) clash = { line: moved.clash, by };
    }
    base = newest;
    unanswered = [];
    keep();
    become({ clash }, changes);
  }

  async function save(): Promise<void> {
    const sending = text;
    const change = onlyChange(base.text, sending);
    if (!change) return;
    unanswered.push(sending);
    try {
      base = { text: sending, hash: await send(base.hash, change) };
      unanswered = [];
      if (heard === base.hash) heard = null;
      keep();
    } catch (error) {
      if (error instanceof RequestError && error.code !== "disconnected" && error.code !== "unreadable") unanswered = [];
      throw error;
    }
  }

  async function run(): Promise<void> {
    let tries = 0;
    try {
      while (isDue || isStale || (heard !== null && heard !== base.hash)) {
        if (isStale || unanswered.length > 0 || heard !== null) {
          const before = heard;
          isStale = false;
          join(await load());
          // What was heard while the text was on its way may be newer than it.
          if (heard === before || heard === base.hash) heard = null;
        }
        if (!isDue) continue;
        isDue = false;
        try { await save(); } catch (error) {
          if (!(error instanceof RequestError) || error.code !== "conflict" || ++tries > mostTries) throw error;
          isDue = isStale = true;
        }
      }
      become({ status: isSaved() ? "saved" : "saving", problem: "" });
      if (!isSaved() && !waiting) later();
    } catch (error) {
      heard = null;
      isDue = isStale = false;
      const code = error instanceof RequestError ? error.code : null;
      if (code === "not-found") { stop(); become({ status: "gone" }); }
      // Nothing is lost when only the look at the newest text failed. The next save finds out.
      else if (!isSaved()) become(code === "disconnected" ? { status: "offline", problem: "" } : { status: "refused", problem: explain(error) });
    }
  }
  function start(): Promise<void> {
    if (state.status === "gone") return Promise.resolve();
    work ??= run().finally(() => { work = null; });
    return work;
  }
  function flush(): Promise<void> {
    stop();
    isDue = true;
    return start();
  }

  if (!isSaved()) { state = { ...state, status: "saving" }; keep(); }
  return {
    text: () => text,
    state: () => state,
    isUnsaved: () => !isSaved(),
    change(changes) {
      if (state.status === "gone") return;
      text = applyChanges(text, changes);
      keep();
      if (isSaved() && !work) { stop(); become({ status: "saved", problem: "" }); return; }
      later();
      if (state.status === "saved") become({ status: "saving" });
    },
    flush,
    look() { isStale = true; return flush(); },
    news(hash) { heard = hash === base.hash ? null : hash; if (heard !== null) void start(); },
    clashSeen: () => become({ clash: null }),
    stop,
  };
}
