import { globSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import type { DatabaseConfig, Row, Value, WorkerAnswer, WorkerRequest, WorkerSetup } from "./database-config.ts";

export type { DatabaseConfig, Row } from "./database-config.ts";

/** What went wrong in the database. `code` is PostgreSQL's own, or "unreachable". */
export class DatabaseError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.name = "DatabaseError"; this.code = code; }
}

/**
 * Waits until the flag is set, or for this long. Being woken is not enough: the thread sets the flag and then wakes whoever waits, so
 * when it is held up between the two, the wake for one answer arrives while the next is awaited.
 */
export function waitForSignal(flag: Int32Array, limitMs: number): void {
  const until = performance.now() + limitMs;
  while (Atomics.load(flag, 0) === 0) if (Atomics.wait(flag, 0, 0, Math.max(0, until - performance.now())) === "timed-out") return;
}

/** Sends one request at a time to the thread that holds the connection, and waits for the answer. */
class Bridge {
  readonly #worker: Worker;
  readonly #port;
  readonly #flag: Int32Array;
  #depth = 0;
  #closed = false;

  constructor(database: DatabaseConfig, exclusive: boolean) {
    const signal = new SharedArrayBuffer(4);
    this.#flag = new Int32Array(signal);
    const { port1, port2 } = new MessageChannel();
    this.#port = port1;
    const setup: WorkerSetup & { port: unknown } = { database, signal, exclusive, port: port2 };
    this.#worker = new Worker(new URL("./database-worker.ts", import.meta.url), { workerData: setup, transferList: [port2], execArgv: ["--disable-warning=ExperimentalWarning"] });
    this.#worker.unref();
    port1.unref();
  }
  ask(request: WorkerRequest): { rows: Row[]; changes: number } {
    if (this.#closed) throw new DatabaseError("The database is closed.", "closed");
    Atomics.store(this.#flag, 0, 0);
    this.#port.postMessage(request);
    // The thread always answers: every wait inside it has an end.
    waitForSignal(this.#flag, 180_000);
    const answer = receiveMessageOnPort(this.#port)?.message as WorkerAnswer | undefined;
    if (!answer) { this.#closed = true; void this.#worker.terminate(); throw new DatabaseError("The database does not answer.", "unreachable"); }
    if (!answer.ok) throw new DatabaseError(answer.message, answer.code);
    return answer;
  }
  transaction<T>(work: () => T): T {
    if (this.#depth > 0) return work();
    this.ask({ op: "script", sql: "BEGIN" });
    this.#depth++;
    try {
      const result = work();
      this.ask({ op: "script", sql: "COMMIT" });
      return result;
    } catch (error) {
      try { this.ask({ op: "script", sql: "ROLLBACK" }); } catch { /* the first error says more */ }
      throw error;
    } finally { this.#depth--; }
  }
  close(): void {
    if (this.#closed) return;
    try { this.ask({ op: "close" }); } catch { /* it is going away */ }
    this.#closed = true;
    void this.#worker.terminate();
  }
}

const numbered = new Map<string, string>();
/** Statements are written with `?`; PostgreSQL numbers its values. */
function withNumbers(sql: string): string {
  let text = numbered.get(sql);
  if (text === undefined) { let count = 0; numbered.set(sql, (text = sql.replace(/\?/g, () => `$${++count}`))); }
  return text;
}
/** PostgreSQL text cannot hold the zero character. */
const storable = (value: Value): Value => (typeof value === "string" && value.includes("\0") ? value.replaceAll("\0", "\uFFFD") : value);

/**
 * JSON that a statement may read. PostgreSQL refuses the whole of one in which any text has the zero character or half a character, so those are
 * replaced as they are in a plain value. What a table keeps of a person's, a model's or another program's words is not made with this: it is read here, never in a statement.
 */
export const jsonFor = (value: unknown): string => JSON.stringify(value, (_name, each: unknown) => (typeof each === "string" ? each.toWellFormed().replaceAll("\0", "\uFFFD") : each));

/** The tables of one person, or the server's own. Each set is a schema, and a statement sees only its own. */
export class Database {
  readonly #bridge: Bridge;
  readonly schema: string;
  constructor(bridge: Bridge, schema: string) { this.#bridge = bridge; this.schema = schema; }

  #ask(sql: string, values: Value[]) { return this.#bridge.ask({ op: "query", schema: this.schema, sql: withNumbers(sql), values: values.map(storable) }); }
  run(sql: string, ...values: Value[]): number { return this.#ask(sql, values).changes; }
  get(sql: string, ...values: Value[]): Row | undefined { return this.#ask(sql, values).rows[0]; }
  all(sql: string, ...values: Value[]): Row[] { return this.#ask(sql, values).rows; }
  /** All or nothing. One inside another is part of the outer one. */
  transaction<T>(work: () => T): T { return this.#bridge.transaction(work); }
  tables(): string[] { return this.all("SELECT table_name FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name", this.schema).map((row) => String(row.table_name)); }
  /** What the tables and their indexes take on disk. */
  bytes(): number { return Number(this.get("SELECT coalesce(sum(pg_total_relation_size(c.oid)), 0)::bigint AS bytes FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ? AND c.relkind = 'r'", this.schema)?.bytes ?? 0); }
}

const migrationsRoot = join(import.meta.dirname, "../../migrations");

/** Creates a schema or brings it up to date. Each step is applied whole or not at all. */
function prepare(bridge: Bridge, schema: string, kind: "server" | "user"): Database {
  if (!/^[a-z0-9_]{1,63}$/.test(schema)) throw new Error("That is not a usable schema name.");
  const database = new Database(bridge, schema);
  bridge.transaction(() => {
    if (!database.get("SELECT 1 AS one FROM pg_namespace WHERE nspname = ?", schema)) database.run(`CREATE SCHEMA "${schema}"`);
    database.run("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  });
  const applied = new Set(database.all("SELECT version FROM schema_version").map((row) => Number(row.version)));
  const steps = globSync("*.sql", { cwd: join(migrationsRoot, kind) }).sort().map((file) => ({ file, version: Number.parseInt(basename(file), 10) }));
  if (Math.max(0, ...applied) > (steps.at(-1)?.version ?? 0)) throw new DatabaseError("The database was made by a newer version of NewHarness. Use that version, or restore a backup.", "newer");
  // Not only those after the newest: a step with a lower number can arrive later, when two changes were made side by side.
  for (const { file, version } of steps.filter((step) => !applied.has(step.version))) {
    bridge.transaction(() => {
      // Sets the schema for the statements of the file.
      database.get("SELECT 1 AS one");
      bridge.ask({ op: "script", sql: readFileSync(join(migrationsRoot, kind, file), "utf8") });
      database.run("INSERT INTO schema_version VALUES (?)", version);
    });
  }
  return database;
}

export type StoreOptions = {
  /** False for a command that works beside a running server. */
  exclusive?: boolean;
};

/** One engine for each test process that asks for one in memory; starting it is slow. */
let shared: Bridge | undefined;

/** Every table the server has: its own, one set for each person, and those of incognito conversations, which are only ever in memory. */
export class Store {
  readonly #bridge: Bridge;
  readonly #prefix: string;
  readonly #ownsBridge: boolean;
  readonly server: Database;
  #memory: { bridge: Bridge; open: Set<string> } | undefined;

  constructor(config: DatabaseConfig, options: StoreOptions = {}) {
    this.#prefix = config.kind === "embedded" ? (config.prefix ?? "") : "";
    const inMemory = config.kind === "embedded" && config.folder === null;
    if (config.kind === "embedded" && config.folder !== null) mkdirSync(dirname(config.folder), { recursive: true, mode: 0o700 });
    this.#bridge = inMemory ? (shared ??= new Bridge(config, false)) : new Bridge(config, options.exclusive ?? true);
    this.#ownsBridge = !inMemory;
    try { this.server = prepare(this.#bridge, `${this.#prefix}server`, "server"); } catch (error) { if (this.#ownsBridge) this.#bridge.close(); throw error; }
  }
  user(id: string): Database { return prepare(this.#bridge, `${this.#prefix}user_${id}`, "user"); }
  removeUser(id: string): void { this.server.run(`DROP SCHEMA IF EXISTS "${`${this.#prefix}user_${id}`.replace(/"/g, "")}" CASCADE`); }

  /** Tables for one incognito conversation, in an engine of its own that never writes to a disk or another machine. */
  incognito(key: string): Database {
    this.#memory ??= { bridge: new Bridge({ kind: "embedded", folder: null }, false), open: new Set() };
    this.#memory.open.add(key);
    return prepare(this.#memory.bridge, `incognito_${key}`, "user");
  }
  /** The engine goes, with its memory, when the last incognito conversation does. */
  endIncognito(key: string): void {
    if (!this.#memory?.open.delete(key)) return;
    if (this.#memory.open.size) { new Database(this.#memory.bridge, "public").run(`DROP SCHEMA "incognito_${key}" CASCADE`); return; }
    this.#memory.bridge.close();
    this.#memory = undefined;
  }
  close(): void {
    this.#memory?.bridge.close();
    this.#memory = undefined;
    if (this.#ownsBridge) this.#bridge.close();
  }
}
