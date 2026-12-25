import { z } from "zod";

/** A file as it was: what it held, by its hash, and who may read, write and run it. `kept`: its content lies in the store. */
const FileState = z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/), mode: z.number().int(), bytes: z.number().int().min(0), kept: z.literal(true).optional() });
export type FileState = z.infer<typeof FileState>;
/** What stood under a name. Null: nothing. */
const State = z.union([FileState, z.literal("folder"), z.null()]);
export type State = z.infer<typeof State>;
/**
 * `inode` and `born`: the number of a folder that was made, and when, so that another one of the same name is not taken for it, also when the disk gave it
 * the same number. `within`: the number of the folder it lies in, 0 when that one was gone again at once. A number is given to another folder only when the
 * first one is gone with all that was in it, so here it is enough.
 */
const Change = z.object({ path: z.string().min(1), before: State, after: State, inode: z.number().optional(), born: z.number().optional(), within: z.number().optional() });
export type Change = z.infer<typeof Change>;
const Undone = z.object({ id: z.string(), paths: z.array(z.string()) });
export type Undone = z.infer<typeof Undone>;
/**
 * One change and all the names it touched. `who`: the conversation it was made for; null for what a person put back. `turn`: the message it was made for.
 * `undoes`: what counts no more once this is done. For what was put back: `forced` when it replaced what somebody else had written, and `theirs` when it
 * brought such a thing back, so that it stays somebody else's.
 */
const Entry = z.object({ id: z.string(), at: z.number(), call: z.string(), who: z.string().nullable(), turn: z.string().nullable(), changes: z.array(Change), undoes: z.array(Undone).optional(), forced: z.literal(true).optional(), theirs: z.literal(true).optional() });
export type Entry = z.infer<typeof Entry>;
const Cut = z.object({ path: z.string(), who: z.string(), at: z.number() });
type Cut = z.infer<typeof Cut>;
/** An `entry` is written before its change, and `done` or `failed` after it. `made`: what a change that failed had come to, before it is known what is left of it. */
const Line = z.union([
  z.object({ turn: z.string(), who: z.string(), at: z.number() }),
  z.object({ entry: Entry, settled: z.literal(true).optional() }),
  z.object({ done: z.string(), changes: z.array(Change), undo: z.boolean() }),
  z.object({ failed: z.string() }),
  z.object({ made: z.string(), changes: z.array(Change) }),
  z.object({ undone: z.array(Undone) }),
  z.object({ dropped: z.array(z.string()), at: z.number() }),
  z.object({ cuts: z.array(Cut) }),
]);
export type Line = z.infer<typeof Line>;

export const isFile = (state: State | "other"): state is FileState => typeof state === "object" && state !== null;
export const same = (a: State | "other", b: State | "other"): boolean => (isFile(a) && isFile(b) ? a.hash === b.hash && a.mode === b.mode : a === b);
const isBelow = (path: string, folder: string) => path.startsWith(`${folder}/`);

/** One name over several changes: `to` is what it was before them, `from` what they left. `broken`: between two of them somebody else changed it. */
export type Net = { path: string; to: State; from: State; broken: boolean; inode?: number | undefined; born?: number | undefined; within?: number | undefined };
/** Names that go back together or not at all, so that what was moved is never at both places or at none. */
export type Group = { nets: Net[]; undone: Undone[] };
/** `folders`: folders that were only made, each of which goes when nothing is in it any more. `cut`: names of which the beginning is not kept any more. */
export type Selection = { groups: Group[]; folders: Group[]; cut: ReadonlySet<string> };

type Kept = Entry & { order: number; pending: boolean };
type Turn = { who: string; event: string; at: number; order: number };
const day = 86_400_000;
const mostTurns = 5000;

/** What was changed in one folder and not put back, as the lines of its file tell it. Knows nothing of the disk. */
export class UndoBook {
  #entries: Kept[] = [];
  #turns: Turn[] = [];
  /** The message that each conversation is at. */
  readonly #current = new Map<string, string>();
  #cuts = new Map<string, Cut>();
  #order = 0;

  /** Lines of another form are passed over. */
  static from(lines: readonly unknown[]): UndoBook {
    const book = new UndoBook();
    for (const line of lines) { const { data } = Line.safeParse(line); if (data) book.apply(data); }
    return book;
  }
  apply(line: Line): void {
    const order = ++this.#order;
    if ("turn" in line) {
      this.#current.set(line.who, line.turn);
      if (!this.#turnOf(line.who, line.turn)) this.#turns.push({ who: line.who, event: line.turn, at: line.at, order });
    } else if ("entry" in line) this.#entries.push({ ...structuredClone(line.entry), order, pending: line.settled !== true });
    else if ("done" in line) {
      const entry = this.#entries.find(({ id }) => id === line.done);
      if (!entry) return;
      entry.changes = structuredClone(line.changes);
      entry.pending = false;
      if (line.undo) this.#undo(entry.undoes ?? []);
      delete entry.undoes;
      this.#clear();
    } else if ("failed" in line) this.#entries = this.#entries.filter(({ id }) => id !== line.failed);
    else if ("made" in line) { const entry = this.pending.find(({ id }) => id === line.made); if (entry) entry.changes = structuredClone(line.changes); }
    else if ("undone" in line) { this.#undo(line.undone); this.#clear(); }
    else if ("dropped" in line) {
      const gone = new Set(line.dropped);
      for (const entry of this.#entries) {
        if (!gone.has(entry.id) || entry.who === null) continue;
        for (const { path } of entry.changes) this.#cut({ path, who: entry.who, at: line.at });
        // Going back to a message from before it would stop halfway.
        this.#turns = this.#turns.filter((turn) => turn.who !== entry.who || turn.order > entry.order);
      }
      this.#entries = this.#entries.filter(({ id }) => !gone.has(id));
    } else for (const cut of line.cuts) this.#cut(cut);
  }
  #cut(cut: Cut): void { this.#cuts.set(JSON.stringify([cut.path, cut.who]), cut); }
  #undo(undone: readonly Undone[]): void {
    const byId = new Map(this.#entries.map((entry) => [entry.id, entry]));
    for (const { id, paths } of undone) { const entry = byId.get(id); if (entry) entry.changes = entry.changes.filter(({ path }) => !paths.includes(path)); }
  }
  #clear(): void { this.#entries = this.#entries.filter(({ changes, pending }) => pending || changes.length > 0); }

  /** The same as one list of lines, each only once. */
  lines(): Line[] {
    const all = [
      ...this.#turns.map(({ order, who, event, at }) => ({ order, line: { turn: event, who, at } as Line })),
      ...this.#entries.map(({ order, pending, ...entry }) => ({ order, line: (pending ? { entry } : { entry, settled: true }) as Line })),
    ].sort((a, b) => a.order - b.order).map(({ line }) => line);
    // The last line of a conversation says where it is.
    const last = new Map(this.#turns.map(({ who, event, at }) => [who, { event, at }]));
    const again = [...this.#current].flatMap(([who, event]): Line[] => { const at = last.get(who); return at && at.event !== event && this.#turnOf(who, event) ? [{ turn: event, who, at: at.at }] : []; });
    return [...(this.#cuts.size ? [{ cuts: [...this.#cuts.values()] }] : []), ...all, ...again];
  }
  get pending(): Entry[] { return this.#entries.filter(({ pending }) => pending); }
  /** Names of which nobody knows yet what became of them. */
  unsettled(): ReadonlySet<string> { return new Set(this.pending.flatMap(({ changes }) => changes.filter(({ before, after }) => isFile(before) || isFile(after)).map(({ path }) => path))); }
  /** Whether the last thing done here to a name left no folder there. */
  isGone(path: string): boolean {
    const last = this.#entries.findLast(({ changes, pending }) => !pending && changes.some((change) => change.path === path))?.changes.find((change) => change.path === path);
    return last !== undefined && last.after !== "folder";
  }
  get size(): number { return this.#entries.length + this.#turns.length; }

  #turnOf(who: string, event: string): Turn | undefined { return this.#turns.find((turn) => turn.who === who && turn.event === event); }
  currentTurn(who: string): string | null { return this.#current.get(who) ?? null; }

  /** Whether something among these replaced, or brought back, what somebody else had written. */
  marks(undone: readonly Undone[]): { forced: boolean; theirs: boolean } {
    const its = this.#entries.filter((entry) => undone.some(({ id }) => id === entry.id));
    return { forced: its.some(({ forced }) => forced), theirs: its.some(({ theirs }) => theirs) };
  }

  /** The contents that must stay. */
  contents(): Map<string, number> {
    const contents = new Map<string, number>();
    for (const { changes } of this.#entries) for (const { before } of changes) if (isFile(before) && before.kept) contents.set(before.hash, before.bytes);
    return contents;
  }
  /** The oldest entries that are too many, never one from `spared` on. */
  tooMany({ bytes, days, entries }: { bytes: number; days: number; entries: number }, now: number, spared?: string): string[] {
    const uses = new Map<string, number>();
    const kept = (each: Entry) => each.changes.flatMap(({ before }) => (isFile(before) && before.kept ? [before] : []));
    let sum = 0;
    for (const entry of this.#entries) for (const { hash, bytes: size } of kept(entry)) { const count = uses.get(hash) ?? 0; if (!count) sum += size; uses.set(hash, count + 1); }
    const gone: string[] = [];
    for (const entry of this.#entries) {
      if (entry.id === spared) break;
      if (entry.at >= now - days * day && sum <= bytes && this.#entries.length - gone.length <= entries) break;
      gone.push(entry.id);
      for (const { hash, bytes: size } of kept(entry)) { const count = (uses.get(hash) ?? 1) - 1; uses.set(hash, count); if (!count) sum -= size; }
    }
    return gone;
  }
  /** Forgets messages and beginnings that nobody can go back to any more. */
  forgetOld(days: number, now: number): void {
    const oldest = now - days * day;
    const live = new Set(this.#entries.flatMap(({ changes }) => changes.map(({ path }) => path)));
    this.#turns = this.#turns.filter(({ who, event, at }) => at >= oldest || this.#entries.some((entry) => entry.who === who && entry.turn === event)).slice(-mostTurns);
    for (const [key, { path, at }] of this.#cuts) if (at < oldest && !live.has(path)) this.#cuts.delete(key);
    const known = new Set(this.#turns.map(({ who }) => who));
    for (const who of this.#current.keys()) if (!known.has(who)) this.#current.delete(who);
  }

  /** Which calls can be put back, by their ids, and whether there is a last turn or anything at all. */
  can(): { calls: string[]; turn: boolean; all: boolean } {
    const any = this.#entries.some(({ who }) => who !== null);
    return { calls: [...new Set(this.#entries.map(({ call }) => call))], turn: any, all: any };
  }

  /** Everything the assistant did here, for one conversation or for all. */
  all(who?: string): Selection {
    const entries = this.#entries.filter((entry) => entry.who !== null && (who === undefined || entry.who === who));
    return this.#selectionOf(entries, new Set([...this.#cuts.values()].filter((cut) => who === undefined || cut.who === who).map(({ path }) => path)));
  }
  /** What was done for one file, with the other names it had. */
  file(path: string, who?: string): Selection {
    const { groups, folders, cut } = this.all(who);
    const its = groups.filter(({ nets }) => nets.some((net) => net.path === path));
    const made = folders.filter(({ nets }) => nets.some((net) => net.path === path || its.some((group) => group.nets.some((each) => isBelow(each.path, net.path)))));
    return { groups: its, folders: made, cut };
  }
  /** What a conversation did since a message. Undefined when nothing is known of that message here. */
  since(who: string, event: string): Selection | undefined {
    const turn = this.#turnOf(who, event);
    return turn && this.#selectionOf(this.#entries.filter((entry) => entry.who === who && entry.order > turn.order), new Set());
  }
  /** What was done for the last message that anything was done for. */
  lastTurn(): Selection {
    const last = this.#entries.findLast(({ who }) => who !== null);
    const first = last && this.#entries.find(({ who, turn }) => who === last.who && turn === last.turn);
    return this.#selectionOf(first ? this.#entries.filter(({ who, order }) => who === first.who && order >= first.order) : [], new Set());
  }
  /** One call, and what was done since to the same names. */
  call(id: string): Selection {
    const names = new Set<string>();
    const taken = this.#entries.filter(({ call, changes }) => {
      const touches = call === id || changes.some(({ path }) => names.has(path) || [...names].some((name) => isBelow(path, name)));
      if (touches) {
        const files = changes.filter(({ before, after }) => isFile(before) || isFile(after));
        // A folder that was made on the way is no reason to take back everything in it.
        for (const { path } of files.length ? files : call === id ? [] : changes) names.add(path);
      }
      return touches;
    });
    return this.#selectionOf(taken, new Set());
  }
  /** What the person put back in between is no change by somebody else. */
  #selectionOf(entries: readonly Entry[], cut: ReadonlySet<string>): Selection {
    const taken = new Set(entries.map(({ id }) => id));
    return selectionOf(this.#entries.flatMap((entry): { entry: Entry; taken: boolean }[] => (taken.has(entry.id) ? [{ entry, taken: true }] : entry.who === null && !entry.theirs && !entry.pending ? [{ entry, taken: false }] : [])), cut);
  }
}
/** In the order in which they were made. Those that are not `taken` only tell how a file got from one state to the next. */
function selectionOf(list: readonly { entry: Entry; taken: boolean }[], cut: ReadonlySet<string>): Selection {
  const nets = new Map<string, Net>();
  const ids = new Map<string, Set<string>>();
  /** Names that belong together point, over others, to the same one. */
  const leads = new Map<string, string>();
  const headOf = (path: string): string => { let head = path; for (let next = leads.get(head); next !== undefined && next !== head; next = leads.get(head)) head = next; return head; };
  const join = (a: string, b: string) => { const [one, other] = [headOf(a), headOf(b)]; if (one !== other) leads.set(other, one); };
  for (const { entry: { id, changes }, taken } of list) {
    if (!taken) {
      for (const { path, before, after, inode, born, within } of changes) { const net = nets.get(path); if (net && same(net.from, before)) { net.from = after; net.inode = inode; net.born = born; net.within = within; } }
      continue;
    }
    const files = changes.filter(({ before, after }) => isFile(before) || isFile(after));
    for (const { path } of files) join((files[0] as Change).path, path);
    for (const { path, before, after, inode, born, within } of changes) {
      const net = nets.get(path);
      if (!net) nets.set(path, { path, to: before, from: after, broken: false, inode, born, within });
      else { net.broken ||= !same(net.from, before); net.from = after; net.inode = inode; net.born = born; net.within = within; }
      ids.set(path, (ids.get(path) ?? new Set()).add(id));
    }
  }
  // Where a file has to stand in the place of a folder, or the other way round, all that is below goes with it.
  const swapped = [...nets.values()].filter(({ to, from }) => (isFile(to) && from === "folder") || (to === "folder" && isFile(from)));
  for (const { path } of swapped) for (const below of nets.keys()) if (isBelow(below, path)) join(path, below);

  const groups = new Map<string, Net[]>();
  for (const net of nets.values()) groups.set(headOf(net.path), [...(groups.get(headOf(net.path)) ?? []), net]);
  const all = [...groups.values()].map((its): Group => {
    const paths = new Map<string, string[]>();
    for (const { path } of its) for (const id of ids.get(path) ?? []) paths.set(id, [...(paths.get(id) ?? []), path]);
    return { nets: its, undone: [...paths].map(([id, each]) => ({ id, paths: each })) };
  });
  // A folder that was only made goes last, when all is out of it, also where a file had its name in between.
  const onlyMade = ({ to, from }: Net) => (to === null && from === "folder") || (to === "folder" && from === null);
  const part = ({ nets: its, undone }: Group, isIn: (net: Net) => boolean): Group[] => {
    const own = its.filter(isIn), paths = new Set(own.map(({ path }) => path));
    return own.length ? [{ nets: own, undone: undone.map(({ id, paths: each }) => ({ id, paths: each.filter((path) => paths.has(path)) })).filter((each) => each.paths.length > 0) }] : [];
  };
  return { groups: all.flatMap((group) => part(group, (net) => !onlyMade(net))), folders: all.flatMap(({ nets: its, undone }) => its.flatMap((net) => part({ nets: [net], undone }, onlyMade))), cut };
}
