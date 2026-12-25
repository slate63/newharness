import { type RefObject, useEffect, useState } from "react";
import { RequestError } from "../protocol-client.ts";
import { call, explain } from "../state/calls.ts";
import { onPushed } from "../state/session.ts";
import { strings } from "../strings.ts";
import { type EntryChange, type FrameNews, mostChanges, readFrameMessage } from "./frame-message.ts";

const sendEvery = 2_000;
const tryAgainAfter = 5_000;
/** A page that says more in one second is not heard any more. */
const mostInOneSecond = 50;

export type PageStore = {
  /** What the frame said, whatever it is. */
  hear: (said: unknown) => void;
  /** What the server says was entered, here or elsewhere. */
  changed: (revision: number, changes: EntryChange[]) => void;
  /** Has everything kept that waits. It ends when nothing waits any more or it could not be kept. */
  save: () => Promise<void>;
  /** Forgets what waits, because the person cleared everything. */
  drop: () => void;
  /** The page is left. */
  stop: () => Promise<void>;
};

/**
 * Has kept what is entered in one frame, name by name, and passes on what was entered in the same item elsewhere. The later one counts.
 * `send` has changes kept, `push` tells the frame, and `tell` says what is wrong, or that nothing is any more.
 */
export function createPageStore({ send, push, tell }: { send: (changes: EntryChange[]) => Promise<{ revision: number }>; push: (changes: EntryChange[]) => void; tell: (problem: string | null) => void }): PageStore {
  const waiting = new Map<string, string | null>();
  /** What the server said while it was not known yet how that stands to what the frame has. */
  const held: { revision: number; changes: EntryChange[] }[] = [];
  let begun: number | null = null;
  let sending: Promise<void> | null = null;
  let last = { revision: 0, names: new Set<string>() };
  let sentAt = 0, second = 0, inSecond = 0;
  let isOff = false, isLeft = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** That a page is not heard any more stays said, whatever becomes of what it sent before. */
  const say = (problem: string | null): void => { if (!isOff) tell(problem); };
  function release(): void {
    if (begun === null || sending) return;
    for (const { revision, changes } of held.splice(0)) {
      if (revision <= begun || revision === last.revision) continue;
      const news = changes.filter(([name]) => !waiting.has(name) && !(revision < last.revision && last.names.has(name)));
      if (news.length) push(news);
    }
  }
  function plan(after = Math.max(0, sentAt + sendEvery - Date.now())): void {
    if (isLeft || sending || !waiting.size) return;
    timer ??= setTimeout(() => { void sendOnce(); }, after);
  }
  /** Says whether it was kept. */
  async function sendOnce(): Promise<boolean> {
    clearTimeout(timer);
    timer = undefined;
    const changes = [...waiting].slice(0, mostChanges);
    for (const [name] of changes) waiting.delete(name);
    sentAt = Date.now();
    const { promise, resolve } = Promise.withResolvers<void>();
    sending = promise;
    let failure: unknown;
    try {
      const { revision } = await send(changes);
      last = { revision, names: new Set(changes.map(([name]) => name)) };
      say(null);
    } catch (error) {
      failure = error;
      // What was entered since then counts more.
      const newer = [...waiting];
      waiting.clear();
      for (const [name, value] of [...changes, ...newer]) waiting.set(name, value);
      say(explain(error));
    }
    sending = null;
    resolve();
    release();
    if (failure === undefined) plan();
    // What the server refused waits for the next entry. It would only refuse it again.
    else if (failure instanceof RequestError && failure.code === "disconnected") plan(tryAgainAfter);
    return failure === undefined;
  }
  async function save(): Promise<void> {
    for (;;) {
      if (sending) await sending;
      if (sending) continue;
      if (!waiting.size || !(await sendOnce())) return;
    }
  }
  return {
    hear: (said) => {
      if (isOff || isLeft) return;
      const now = Date.now();
      if (now - second >= 1_000) { second = now; inSecond = 0; }
      if (++inSecond > mostInOneSecond) { say(strings.items.entered.tooMuch); isOff = true; return; }
      const message = readFrameMessage(said);
      if (message?.type === "stored") { begun ??= message.revision; release(); }
      if (message?.type !== "save") return;
      for (const [name, value] of message.changes) { waiting.delete(name); waiting.set(name, value); }
      plan();
    },
    changed: (revision, changes) => { held.push({ revision, changes }); release(); },
    save,
    drop: () => { waiting.clear(); },
    stop: () => { isLeft = true; clearTimeout(timer); timer = undefined; return save(); },
  };
}

type Open = { conversationId: string; id: string; store: PageStore };
const open = new Set<Open>();
/** Pages that were left while something was still on its way. */
const leaving = new Map<string, Promise<void>>();
onPushed((event) => {
  if (event.type !== "panel.data-changed") return;
  for (const { conversationId, id, store } of open) if (id === event.id && conversationId === event.conversationId) store.changed(event.revision, event.changes);
});

/** Before a page is loaded again: what was entered in it a moment ago is kept by then. */
export async function entriesSaved(id: string): Promise<void> {
  await Promise.all([leaving.get(id), ...[...open].filter((each) => each.id === id).map(({ store }) => store.save())]);
}
export async function clearEntries(conversationId: string, id: string): Promise<void> {
  for (const each of open) if (each.id === id) each.store.drop();
  await call("panel.clearData", { conversationId, id });
}
/** One JSON object with everything that was entered. Written by hand, because in an object a name like `__proto__` is lost. */
export async function enteredText(conversationId: string, id: string): Promise<string> {
  const { values } = await call("panel.data", { conversationId, id });
  return values.length ? `{\n${values.map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)}`).join(",\n")}\n}\n` : "{}\n";
}

/** Listens to the frame at `url`, and to nothing else, for a page whose script runs. The page never says which item it is. Gives what is wrong with keeping its entries. */
export function usePageStore({ conversationId, id }: { conversationId: string; id: string }, url: string | undefined, keeps: boolean, windows: RefObject<Map<string, HTMLIFrameElement>>): string | null {
  const [problem, setProblem] = useState<{ url: string; text: string | null } | null>(null);
  useEffect(() => {
    if (url === undefined) return;
    const frame = (): Window | null | undefined => windows.current.get(url)?.contentWindow;
    const store = createPageStore({
      send: (changes) => call("panel.saveData", { conversationId, id, changes }),
      push: (changes) => frame()?.postMessage({ type: "data", changes } satisfies FrameNews, "*"),
      tell: (text) => setProblem({ url, text }),
    });
    const mine: Open = { conversationId, id, store };
    open.add(mine);
    const listen = (event: MessageEvent<unknown>): void => {
      if (event.source === null || event.source !== frame()) return;
      // The server says what is kept. An earlier version may ask for it all the same.
      if (!keeps && (event.data as { type?: unknown } | null)?.type !== "stored") return;
      store.hear(event.data);
    };
    addEventListener("message", listen);
    return () => {
      removeEventListener("message", listen);
      open.delete(mine);
      const left = store.stop().finally(() => { if (leaving.get(id) === left) leaving.delete(id); });
      leaving.set(id, left);
    };
  }, [conversationId, id, url, keeps, windows]);
  return problem?.url === url ? (problem?.text ?? null) : null;
}
