import type { ConversationEvent, HelperActivity, HelperProgress, HelperStep, HelperTrace, HelperWork } from "@newharness/protocol";
import type { Watch } from "../conversation/engine.ts";
import { notFound } from "../errors.ts";
import type { Bus } from "../users/bus.ts";
import type { HelperTask } from "./plan.ts";
import type { Outcome, TaskState } from "./schedule.ts";

/** What is kept and sent of one helper. Whatever it does, a browser never gets more than this at a time. */
export const limits = {
  steps: 40, line: 120, name: 60, text: 4000, said: 160, report: 20_000,
  /** The least time between two messages, in milliseconds: about what all helpers do, and about the work of one that is open. */
  activityEvery: 500, workEvery: 300,
} as const;

type Entry = {
  id: string; helper: string; state: TaskState; began: number | null; ended: number | null; now?: HelperActivity | undefined; said?: string;
  steps: (HelperStep & { callId: string })[]; count: number; text: string; textCut: boolean; report: HelperWork["report"];
  /** The reply that arrives next starts a new text. */
  fresh: boolean;
};
type Sent = { activity: (tasks: { id: string; now: HelperActivity }[]) => void; work: (work: Omit<HelperWork, "steps"> & { steps?: HelperStep[] }) => void; wanted: (taskId: string) => boolean };

const clip = (text: string, most: number): string => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const telling = ["command", "path", "query", "pattern", "name", "handle", "title", "text"];
/** The one argument that says most about a call. */
function aboutCall(args: string): string {
  try {
    const parsed = JSON.parse(args) as Record<string, unknown> | null;
    const found = telling.map((name) => parsed?.[name]).find((value) => typeof value === "string" && value.trim());
    return clip(String(found ?? "").trim().split("\n")[0] ?? "", limits.line);
  } catch { return ""; }
}
/** One line of a report as plain words: the first of a good one, the last of a failed one, which is where the reason is. */
export function saidIn(text: string, last = false): string {
  const lines = text.slice(last ? -2000 : 0, last ? undefined : 2000).split("\n")
    .map((line) => line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/, "").replace(/[*`]+/g, "").replace(/^\[(.*)\]$/, "$1").trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  return clip((last ? lines.at(-1) : lines[0]) ?? "", limits.said);
}

/** Sends at once, and after that at most once in `every` milliseconds, always what is newest. */
function paced(every: number, send: () => void): { ask: () => void; end: () => void } {
  let timer: NodeJS.Timeout | undefined;
  let again = false;
  const ask = (): void => {
    if (timer) { again = true; return; }
    send();
    timer = setTimeout(() => { timer = undefined; if (again) { again = false; ask(); } }, every).unref();
  };
  return { ask, end: () => { clearTimeout(timer); timer = undefined; again = false; } };
}

/** What a person sees of one `delegate` call while it runs. It is kept in memory only: a call does not outlive the server. */
export class HelperBoard {
  readonly callId: string;
  readonly #clock: () => number;
  readonly #began: number;
  readonly #entries: Map<string, Entry>;
  readonly #changed = new Set<string>();
  readonly #pace = new Map<string, ReturnType<typeof paced>>();
  readonly #activity = paced(limits.activityEvery, () => this.#sendActivity());
  /** Helpers whose steps changed since they were last sent. */
  readonly #newSteps = new Set<string>();
  sent: Sent | undefined;
  stop: (taskId: string) => Promise<void> | undefined = () => undefined;

  constructor(callId: string, tasks: readonly HelperTask[], clock = () => performance.now()) {
    this.callId = callId;
    this.#clock = clock;
    this.#began = clock();
    this.#entries = new Map(tasks.map(({ id, helper }) => [id, { id, helper, state: "waiting", began: null, ended: null, steps: [], count: 0, text: "", textCut: false, report: null, fresh: true }]));
  }

  has(taskId: string): boolean { return this.#entries.has(taskId); }
  #entry(taskId: string): Entry { const entry = this.#entries.get(taskId); if (!entry) throw notFound("helper"); return entry; }
  #times({ began, ended }: Entry): { startedMs: number | null; ms: number } {
    return began === null ? { startedMs: null, ms: 0 } : { startedMs: Math.round(began - this.#began), ms: Math.round((ended ?? this.#clock()) - began) };
  }
  progress(): HelperProgress {
    return {
      callId: this.callId, ms: Math.round(this.#clock() - this.#began),
      tasks: [...this.#entries.values()].map((entry) => ({ id: entry.id, helper: entry.helper, state: entry.state, ...this.#times(entry), ...(entry.now ? { now: entry.now } : {}), ...(entry.said ? { said: entry.said } : {}) })),
    };
  }
  work(taskId: string): HelperWork {
    const { steps, count, text, textCut, report } = this.#entry(taskId);
    return { callId: this.callId, taskId, steps: steps.map(({ callId: _callId, ...step }) => step), earlier: count - steps.length, text, textCut, report };
  }
  /** What stays with the result once the call is over. */
  kept(taskId: string): HelperTrace {
    const { steps, earlier } = this.work(taskId);
    const entry = this.#entry(taskId);
    return { id: taskId, ...this.#times(entry), said: entry.said ?? "", steps, earlier };
  }

  /** Returns whether anything is different now. */
  set(taskId: string, state: TaskState, outcome?: Outcome): boolean {
    const entry = this.#entry(taskId);
    if (entry.state === state) return false;
    entry.state = state;
    if (state === "running") entry.began ??= this.#clock();
    if (!outcome) return true;
    if (entry.began !== null) entry.ended = this.#clock();
    entry.now = undefined;
    entry.said = saidIn(outcome.text, state === "failed");
    entry.report = { text: outcome.text.slice(0, limits.report), cut: outcome.text.length > limits.report };
    for (const step of entry.steps) if (step.state === "running") step.state = "failed";
    this.#newSteps.add(taskId);
    this.#changed.delete(taskId);
    this.#pace.get(taskId)?.end();
    this.#sendWork(taskId);
    return true;
  }

  /** Follows one helper's conversation. */
  watch(taskId: string): Watch {
    const entry = this.#entry(taskId);
    const now = (what: HelperActivity["what"], tool = "", about = ""): void => {
      if (entry.ended !== null || (entry.now?.what === what && entry.now.tool === tool && entry.now.about === about)) return;
      entry.now = { what, tool: tool.slice(0, limits.name), about };
      this.#changed.add(taskId);
      this.#activity.ask();
    };
    const waiting: { id: string; name: string; arguments: string }[] = [];
    const begin = (): void => {
      const call = waiting[0];
      if (!call) return now("thinking");
      const step = { n: ++entry.count, callId: call.id, tool: call.name.slice(0, limits.name), about: aboutCall(call.arguments), state: "running" as const, summary: "" };
      entry.steps = [...entry.steps, step].slice(-limits.steps);
      this.#newSteps.add(taskId);
      now("tool", step.tool, step.about);
    };
    const write = (text: string): void => {
      entry.textCut = (entry.textCut && !entry.fresh) || text.length > limits.text;
      entry.text = text.slice(-limits.text);
      entry.fresh = false;
    };
    const wake = (): void => { if (entry.ended === null && this.sent?.wanted(taskId)) this.#paceOf(taskId).ask(); };
    return {
      activity: (activity) => { if (activity === "queued") now("queued"); else if (activity === "running" && entry.now?.what === "queued") now("thinking"); },
      delta: (part, text) => {
        if (part === "text") { write((entry.fresh ? "" : entry.text) + text); now("writing"); wake(); }
        else if (part === "tool") now("preparing", text);
        else now("thinking");
      },
      event: (event: ConversationEvent) => {
        if (event.kind === "assistant") {
          if (event.body.text) { entry.fresh = true; write(event.body.text); }
          entry.fresh = true;
          waiting.splice(0, waiting.length, ...event.body.toolCalls);
          if (waiting.length) begin();
          wake();
        } else if (event.kind === "tool") {
          const step = entry.steps.findLast((each) => each.callId === event.body.callId);
          if (step) { step.state = event.body.ok ? "done" : "failed"; step.summary = clip(event.body.summary, limits.line); }
          this.#newSteps.add(taskId);
          const at = waiting.findIndex((call) => call.id === event.body.callId);
          if (at >= 0) waiting.splice(at, 1);
          begin();
          wake();
        }
      },
    };
  }

  #paceOf(taskId: string): ReturnType<typeof paced> {
    let pace = this.#pace.get(taskId);
    if (!pace) this.#pace.set(taskId, (pace = paced(limits.workEvery, () => this.#sendWork(taskId))));
    return pace;
  }
  #sendWork(taskId: string): void {
    if (!this.sent?.wanted(taskId)) return;
    const { steps, ...rest } = this.work(taskId);
    this.sent.work(this.#newSteps.delete(taskId) ? { ...rest, steps } : rest);
  }
  #sendActivity(): void {
    const tasks = [...this.#changed].flatMap((id) => { const { now } = this.#entry(id); return now ? [{ id, now }] : []; });
    this.#changed.clear();
    if (tasks.length) this.sent?.activity(tasks);
  }
  /** Nothing is sent any more. */
  end(): void {
    this.#activity.end();
    for (const pace of this.#pace.values()) pace.end();
    this.sent = undefined;
  }
}

/** Under which name a browser has a helper open. No conversation has a name like it. */
const keyOf = (conversationId: string, callId: string, taskId: string): string => JSON.stringify([conversationId, callId, taskId]);

/** The boards of the calls that run now, each with the person it belongs to. */
export class HelperBoards {
  readonly #bus: Bus;
  readonly #boards = new Map<string, { userId: string; board: HelperBoard }>();
  constructor(bus: Bus) { this.#bus = bus; }

  /** Returns how to take it away again. */
  show(userId: string, id: string, board: HelperBoard): () => void {
    const key = (taskId: string) => keyOf(id, board.callId, taskId);
    this.#boards.set(id, { userId, board });
    board.sent = {
      activity: (tasks) => this.#bus.toOpen(userId, id, { type: "conversation.helper-activity", id, callId: board.callId, tasks }),
      work: (work) => this.#bus.toOpen(userId, key(work.taskId), { type: "conversation.helper-work", id, work }),
      wanted: (taskId) => this.#bus.isOpen(userId, key(taskId)),
    };
    return () => {
      board.end();
      if (this.#boards.get(id)?.board === board) this.#boards.delete(id);
      for (const { id: taskId } of board.progress().tasks) this.#bus.forget(userId, key(taskId));
    };
  }
  progress(id: string): HelperProgress | undefined { return this.#boards.get(id)?.board.progress(); }

  #find(userId: string, id: string, callId: string, taskId: string): HelperBoard {
    const found = this.#boards.get(id);
    if (found?.userId !== userId || found.board.callId !== callId || !found.board.has(taskId)) throw notFound("helper");
    return found.board;
  }
  open(userId: string, { id, callId, taskId }: { id: string; callId: string; taskId: string }, opened: Set<string>): HelperWork {
    const work = this.#find(userId, id, callId, taskId).work(taskId);
    opened.add(keyOf(id, callId, taskId));
    return work;
  }
  close({ id, callId, taskId }: { id: string; callId: string; taskId: string }, opened: Set<string>): void { opened.delete(keyOf(id, callId, taskId)); }
  /** Waits until the helper has stopped. One that had already ended is left as it is. */
  async stop(userId: string, { id, callId, taskId }: { id: string; callId: string; taskId: string }): Promise<void> { await this.#find(userId, id, callId, taskId).stop(taskId); }
}
