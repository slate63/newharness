import type { FactoryLine, LineSettings, OrderLog, OrderState, WorkOrder } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { storable } from "../online/characters.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { isBuilding, mayFollow, steps } from "./states.ts";

/** How often one test ran and how. `key`: its file, class and name, joined by a newline. */
export type TestCount = { key: string; passed: number; failed: number; skipped: number };
/** A line with what is never sent. */
export type StoredLine = Omit<FactoryLine, "trying"> & { /** Hash of the package files when the checks last passed. */ packages: string | null };
/** An order with what is never sent. */
export type StoredOrder = Omit<WorkOrder, "checking"> & {
  /** Those of the line as they were when it began. */
  settings: LineSettings | null;
  /** The saved state of the files at the base. */
  held: string | null;
  /** The saved state that the last gate looked at. */
  seen: string | null;
  /** The saved state that a gate runs tests on. It stays when the gate is cut off, so that what the tests left behind is told from the work. */
  judged: string | null;
  /** The copy of the clean check. */
  cleanId: string | null;
  /** A copy that is still to be deleted. */
  leaving: string | null;
  /** The saved state that the files of `leaving` were last known in. Null: only programs of the server have worked there. */
  leavingSeen: string | null;
  testHash: string | null;
  /** Keys of the tests that show the bug. */
  shown: string[];
  /** Hash of the package files when it began. */
  packages: string | null;
  round: number;
  /** How often in a row the model could not answer at this step, so that it was begun again by itself. */
  unanswered: number;
  workedMs: number; released: string[]; lastMark: string; lastOutput: string;
};
type LineBody = Omit<StoredLine, "id" | "version" | "workspaceId">;
/** What stands in columns of its own is not in the body. */
type OrderBody = Omit<StoredOrder, "id" | "number" | "version" | "lineId" | "state" | "workspaceId" | "cleanId" | "leaving" | "createdAt" | "changedAt">;
/** What may change once an order is there. The store itself sets the rest. */
export type OrderChange = Partial<Omit<StoredOrder, "id" | "number" | "version" | "lineId" | "createdAt" | "changedAt">>;
type LogBody = Pick<OrderLog, "reason" | "conversationId" | "commit" | "results">;

const fresh: Omit<OrderBody, "title" | "report"> = {
  asks: null, reason: "", try: 0, brief: null, briefHash: null, base: null, branch: null, conversationId: null, test: null, changed: null, commit: null,
  settings: null, held: null, seen: null, judged: null, leavingSeen: null, testHash: null, shown: [], packages: null, round: 0, unanswered: 0, workedMs: 0, released: [], lastMark: "", lastOutput: "",
};
/** Without `tests`, which only the gates read. */
const columns = "id, number, version, created_at, updated_at, line_id, state, workspace_id, clean_id, leaving, body";
/** Texts of a model, a report and a program are in it. They can hold characters that the database cannot read in JSON. */
const bodyOf = (body: LineBody | OrderBody | LogBody): string => JSON.stringify(storable(body));
const idIn = (value: Row[string] | undefined): string | null => (value === null || value === undefined ? null : String(value));

/** What a workspace is busy with while a line is tried, and a copy while an order is checked there. */
export const tryingChecks = "trying the checks", checkingOrder = "checking a work order";
type Manager = Pick<Services["workspaceManager"], "doing">;
/** What a page may see of a line. */
export const sentLine = ({ id, version, workspaceId, name, base, settings, on, problem, tried }: StoredLine, manager: Manager): FactoryLine =>
  ({ id, version, workspaceId, name, base, settings, on, problem, tried, trying: manager.doing(workspaceId) === tryingChecks });
/** What a page may see of an order. */
export const sentOrder = ({ id, number, version, lineId, title, report, state, asks, reason, try: tries, brief, briefHash, base, branch, workspaceId, conversationId, test, changed, commit, cleanId, createdAt, changedAt }: StoredOrder, manager: Manager): WorkOrder => ({
  id, number, version, lineId, title, report, state, asks, reason, try: tries, brief, briefHash, base, branch, workspaceId, conversationId, test, changed, commit, createdAt, changedAt,
  checking: [workspaceId, cleanId].some((copy) => copy !== null && manager.doing(copy) === checkingOrder),
});

/** Lines, work orders and their log, in the person's own tables. */
export class FactoryStore {
  readonly #bus: Services["bus"];
  constructor({ bus }: Pick<Services, "bus">) { this.#bus = bus; }
  #tell(space: UserSpace): void { this.#bus.toUser(space.id, { type: "factory.changed" }); }

  #line(row: Row): StoredLine { return { ...(JSON.parse(String(row.body)) as LineBody), id: String(row.id), version: Number(row.version), workspaceId: String(row.workspace_id) }; }
  lines(space: UserSpace): StoredLine[] { return space.db.all("SELECT * FROM factory_lines ORDER BY id").map((row) => this.#line(row)); }
  /** One of this person's, or it is not there. */
  line(space: UserSpace, id: string): StoredLine {
    const row = space.db.get("SELECT * FROM factory_lines WHERE id = ?", id);
    if (!row) throw notFound("line");
    return this.#line(row);
  }
  /** Without an id it is a new one. One that was deleted meanwhile is not made again. */
  saveLine(space: UserSpace, line: Omit<StoredLine, "id" | "version"> & { id?: string }): StoredLine {
    const { workspaceId, name, base, settings, on, problem, tried, packages } = line, id = line.id ?? newId();
    if (space.db.get("SELECT 1 AS one FROM factory_lines WHERE workspace_id = ? AND id <> ?", workspaceId, id)) throw new UserError("conflict", "This workspace has a line already.");
    const body = bodyOf({ name, base, settings, on, problem, tried, packages } satisfies LineBody);
    if (line.id === undefined) space.db.run("INSERT INTO factory_lines (id, version, hash, updated_at, workspace_id, body) VALUES (?, 1, ?, ?, ?, ?)", id, sha256(body), now(), workspaceId, body);
    else if (!space.db.run("UPDATE factory_lines SET version = version + 1, hash = ?, updated_at = ?, workspace_id = ?, body = ? WHERE id = ?", sha256(body), now(), workspaceId, body, id)) throw notFound("line");
    this.#tell(space);
    return this.line(space, id);
  }
  /** Its orders go with it. */
  deleteLine(space: UserSpace, id: string): void {
    if (!space.db.run("DELETE FROM factory_lines WHERE id = ?", id)) throw notFound("line");
    this.#tell(space);
  }

  #order(row: Row): StoredOrder {
    return {
      ...(JSON.parse(String(row.body)) as OrderBody), id: String(row.id), number: Number(row.number), version: Number(row.version), lineId: String(row.line_id), state: String(row.state) as OrderState,
      workspaceId: idIn(row.workspace_id), cleanId: idIn(row.clean_id), leaving: idIn(row.leaving), createdAt: String(row.created_at), changedAt: String(row.updated_at),
    };
  }
  /** The oldest first. */
  orders(space: UserSpace, lineId?: string): StoredOrder[] {
    const rows = lineId === undefined ? space.db.all(`SELECT ${columns} FROM work_orders ORDER BY number`) : space.db.all(`SELECT ${columns} FROM work_orders WHERE line_id = ? ORDER BY number`, lineId);
    return rows.map((row) => this.#order(row));
  }
  /** Those of all lines in one of these states, the oldest first. */
  inState(space: UserSpace, ...states: OrderState[]): StoredOrder[] {
    return space.db.all(`SELECT ${columns} FROM work_orders WHERE state IN (${states.map(() => "?").join(", ")}) ORDER BY number`, ...states).map((row) => this.#order(row));
  }
  /** Those that a step is at work on, of all lines. */
  building(space: UserSpace): StoredOrder[] { return this.inState(space, ...steps).filter(isBuilding); }
  /** One of this person's, or it is not there. */
  order(space: UserSpace, id: string): StoredOrder {
    const row = space.db.get(`SELECT ${columns} FROM work_orders WHERE id = ?`, id);
    if (!row) throw notFound("work order");
    return this.#order(row);
  }
  /** The order whose copy this is. */
  at(space: UserSpace, workspaceId: string): StoredOrder | undefined {
    const row = space.db.get(`SELECT ${columns} FROM work_orders WHERE workspace_id = ?`, workspaceId);
    return row && this.#order(row);
  }
  /** Those with a copy that is to be deleted: one they left, or any of an order that has ended. */
  withLeftCopies(space: UserSpace): StoredOrder[] {
    const ended = "state IN ('turned-down', 'merged') AND (workspace_id IS NOT NULL OR clean_id IS NOT NULL)";
    return space.db.all(`SELECT ${columns} FROM work_orders WHERE leaving IS NOT NULL OR (${ended}) ORDER BY number`).map((row) => this.#order(row));
  }
  log(space: UserSpace, id: string): OrderLog[] {
    return space.db.all("SELECT * FROM work_order_log WHERE order_id = ? ORDER BY seq", id).map((row) => ({ ...(JSON.parse(String(row.body)) as LogBody), seq: Number(row.seq), at: String(row.at), state: String(row.state) as OrderState }));
  }
  #note(space: UserSpace, id: string, at: string, state: OrderState, { reason = "", conversationId = null, commit = null, results = [] }: Partial<OrderLog>): void {
    const seq = Number(space.db.get("SELECT coalesce(max(seq), 0) + 1 AS next FROM work_order_log WHERE order_id = ?", id)?.next);
    space.db.run("INSERT INTO work_order_log (order_id, seq, at, state, body) VALUES (?, ?, ?, ?, ?)", id, seq, at, state, bodyOf({ reason, conversationId, commit, results } satisfies LogBody));
  }
  create(space: UserSpace, { lineId, title, report }: { lineId: string; title: string; report: string }): StoredOrder {
    const id = newId(), at = now(), state = "brief", body = bodyOf({ ...fresh, title, report } satisfies OrderBody);
    this.line(space, lineId);
    space.db.transaction(() => {
      const number = Number(space.db.get("SELECT coalesce(max(number), 0) + 1 AS next FROM work_orders")?.next);
      space.db.run(
        "INSERT INTO work_orders (id, number, version, hash, created_at, updated_at, line_id, state, body) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)", id, number, sha256(state + body), at, at, lineId, state, body,
      );
      this.#note(space, id, at, state, {});
    });
    this.#tell(space);
    return this.order(space, id);
  }
  /**
   * The only way an order changes. A `state` in the patch has to be one that may follow, so what was done already is not done twice. The log gets a line
   * for each change of state, and for any other change that comes with a `log`. What that leaves out is taken from the patch; its number, time and state are set here.
   */
  change(space: UserSpace, id: string, patch: OrderChange, log?: Partial<OrderLog>): StoredOrder {
    space.db.transaction(() => {
      const before = this.order(space, id), at = now();
      if (patch.state !== undefined && !mayFollow(before.state, patch.state)) throw new UserError("conflict", "This work order is in another state now. Look again.");
      const { id: _id, number: _number, version: _version, lineId: _lineId, createdAt: _createdAt, changedAt: _changedAt, state = before.state, workspaceId, cleanId, leaving, ...rest } = { ...before, ...patch };
      // Any other new round, and any new step, begins to count anew.
      if (patch.unanswered === undefined && (patch.state !== undefined || patch.round !== undefined)) rest.unanswered = 0;
      const body = bodyOf(rest satisfies OrderBody);
      space.db.run("UPDATE work_orders SET version = version + 1, hash = ?, updated_at = ?, state = ?, workspace_id = ?, clean_id = ?, leaving = ?, body = ? WHERE id = ?", sha256(state + body), at, state, workspaceId, cleanId, leaving, body, id);
      if (patch.state !== undefined || log) this.#note(space, id, at, state, { reason: patch.reason, conversationId: patch.conversationId, commit: patch.commit, ...log });
    });
    this.#tell(space);
    return this.order(space, id);
  }
  /** Its log goes with it. */
  deleteOrder(space: UserSpace, id: string): void {
    if (!space.db.run("DELETE FROM work_orders WHERE id = ?", id)) throw notFound("work order");
    this.#tell(space);
  }
  /** How the tests went before the work, or null when they have not run yet. */
  tests(space: UserSpace, id: string): TestCount[] | null {
    const row = space.db.get("SELECT tests FROM work_orders WHERE id = ?", id);
    if (!row) throw notFound("work order");
    return row.tests === null ? null : (JSON.parse(String(row.tests)) as TestCount[]);
  }
  keepTests(space: UserSpace, id: string, tests: TestCount[]): void {
    if (!space.db.run("UPDATE work_orders SET tests = ? WHERE id = ?", JSON.stringify(tests), id)) throw notFound("work order");
  }
}

/** Kept for each server, because several can run in one process. */
const made = new WeakMap<UserSpaces, FactoryStore>();
export function factoryStore(services: Services): FactoryStore {
  const there = made.get(services.spaces) ?? new FactoryStore(services);
  made.set(services.spaces, there);
  return there;
}
