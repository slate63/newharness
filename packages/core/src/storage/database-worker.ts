/**
 * Talks to PostgreSQL for the thread that started it, one statement at a time. The core's own thread waits for each answer,
 * so a piece of work that reads and then writes is never interleaved with another's.
 */
import { type MessagePort, workerData } from "node:worker_threads";
import { privateStream } from "@newharness/nethelper";
import type { Client } from "pg";
import type { DatabaseConfig, Row, Value, WorkerAnswer, WorkerRequest, WorkerSetup } from "./database-config.ts";

type Outcome = { rows: Row[]; changes: number };
type Engine = { query: (schema: string, sql: string, values: Value[]) => Promise<Outcome>; script: (sql: string) => Promise<void>; close: () => Promise<void> };
const { database, signal, exclusive, port } = workerData as WorkerSetup & { port: MessagePort };
const flag = new Int32Array(signal);
const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
class Unreachable extends Error { readonly code = "unreachable"; }
const choose = (schema: string) => `SET search_path TO "${schema}"`;

async function embedded(folder: string | null): Promise<Engine> {
  const { PGlite } = await import("@electric-sql/pglite");
  const engine = folder === null ? await PGlite.create() : await PGlite.create(folder);
  let chosen = "";
  return {
    query: async (schema, sql, values) => {
      if (chosen !== schema) { await engine.exec(choose(schema)); chosen = schema; }
      const result = await engine.query<Row>(sql, values);
      return { rows: result.rows, changes: result.affectedRows ?? 0 };
    },
    // Undoing a transaction undoes the choice of schema made in it.
    script: async (sql) => { if (sql === "ROLLBACK") chosen = ""; await engine.exec(sql); },
    close: () => engine.close(),
  };
}

/** A connection and the schema chosen on it. A new connection starts without one, so the two are never kept apart. */
type Live = { client: Client; schema: string };

/** One connection. When it is lost, it is made again in the background, so the core never waits long for a database that stays away. */
function server(config: Extract<DatabaseConfig, { kind: "server" }>): Engine {
  let live: Live | undefined;
  /** The connection with an open transaction. What belongs to it must not go on over another one. */
  let inTransaction: Live | undefined;
  let everConnected = false;
  let closed = false;
  let connecting: Promise<void> | undefined;
  let reason = "";
  let lostAt = 0;
  const drop = (gone: Client) => {
    if (live?.client !== gone) return;
    live = undefined;
    lostAt = Date.now();
    reconnect();
  };
  const attempt = async (): Promise<Live> => {
    const pg = (await import("pg")).default;
    const client = new pg.Client({
      stream: () => privateStream(config.socket) as never, host: config.tls?.host ?? "localhost", database: config.name, user: config.user, password: config.password,
      ssl: config.tls ? { rejectUnauthorized: config.tls.verify, ...(config.tls.ca ? { ca: config.tls.ca } : {}) } : false,
      application_name: "newharness", statement_timeout: 60_000, query_timeout: 70_000,
      // Longer than the helper takes to try every address of the server's name.
      connectionTimeoutMillis: 48_000,
      // Everyone waits while a statement does. A backup of the database can hold its locks for hours.
      lock_timeout: 5000,
      types: { getTypeParser: ((id: number, format: "text") => (id === 20 || id === 1700 ? Number : pg.types.getTypeParser(id, format))) as never },
    });
    client.on("error", () => drop(client));
    client.on("end", () => drop(client));
    try {
      await client.connect();
      // Without these the database would hold on to a connection whose other end lost power, and to its lock, for hours.
      if (config.external) await client.query("SET tcp_keepalives_idle = 20; SET tcp_keepalives_interval = 5; SET tcp_keepalives_count = 4; SET tcp_user_timeout = 40000");
      // Two servers on one database would each act on what the other is doing.
      if (exclusive) {
        const { rows } = await client.query("SELECT pg_try_advisory_lock(20261221) AS held");
        if (!(rows[0] as { held: boolean }).held) throw Object.assign(new Error("another NewHarness server is using this database. If there is none, the connection of one that ended suddenly is still open; that passes within a minute or two"), { code: "in-use" });
      }
      return { client, schema: "" };
    } catch (error) { void client.end().catch(() => undefined); throw error; }
  };
  /** Tries until it works, or at the first start until there is no point in trying. */
  function reconnect(): void {
    connecting ??= (async () => {
      const until = everConnected ? Number.POSITIVE_INFINITY : Date.now() + 90_000;
      while (!closed) {
        try { live = await attempt(); everConnected = true; return; } catch (error) {
          const { message, code } = error as Error & { code?: string };
          reason = message || code || "no answer";
          // A wrong password, name or certificate does not mend itself.
          const lasting = /^(28|3D|42)/.test(code ?? "") || /SSL|certificate|self-signed|altnames/i.test(reason);
          if (!everConnected && (lasting || Date.now() >= until)) return;
          await pause(everConnected ? 1000 : 500);
        }
      }
    })().finally(() => { connecting = undefined; });
  }
  const connected = async (): Promise<Live> => {
    if (inTransaction && inTransaction !== live) throw new Unreachable("The connection to the database was lost.");
    if (live) return live;
    reconnect();
    // A short wait bridges a restart of the database. After that, whoever asks is told at once.
    if (!everConnected) await connecting;
    else await Promise.race([connecting, pause(Math.max(0, lostAt + 4000 - Date.now()))]);
    if (live as Live | undefined) return live as unknown as Live;
    throw new Unreachable(`The database cannot be used: ${reason || "no answer"}`);
  };
  const run = async (on: Live, sql: string, values?: Value[]): Promise<Outcome> => {
    if (live !== on) throw new Unreachable("The connection to the database was lost.");
    try {
      const result = values ? await on.client.query(sql, values.map((value) => (value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value))) : await on.client.query(sql);
      return { rows: (result.rows ?? []) as Row[], changes: result.rowCount ?? 0 };
    } catch (error) {
      const { code = "" } = error as { code?: string };
      // Class 57 is the database shutting down. Anything without its own code is not an answer from it, so the state of this connection is unknown.
      if (!/^[0-9A-Z]{5}$/.test(code) || code === "EPIPE" || /^57P/.test(code)) { drop(on.client); void on.client.end().catch(() => undefined); throw new Unreachable("The connection to the database was lost."); }
      throw error;
    }
  };
  return {
    query: async (schema, sql, values) => {
      const on = await connected();
      if (on.schema !== schema) { await run(on, choose(schema)); on.schema = schema; }
      return run(on, sql, values);
    },
    script: async (sql) => {
      if (sql === "ROLLBACK") {
        const on = inTransaction;
        inTransaction = undefined;
        // Without the connection there is nothing left to undo. With it, the choice of schema is undone too.
        if (!on || on !== live) return;
        on.schema = "";
        await run(on, sql);
        return;
      }
      const on = await connected();
      await run(on, sql);
      if (sql === "BEGIN") inTransaction = on;
      if (sql === "COMMIT") inTransaction = undefined;
    },
    close: async () => { closed = true; const last = live; live = undefined; await last?.client.end().catch(() => undefined); },
  };
}

let engine: Engine | undefined;
async function handle(request: WorkerRequest): Promise<Outcome> {
  const none = { rows: [], changes: 0 };
  if (request.op === "close") { await engine?.close(); return none; }
  engine ??= database.kind === "embedded" ? await embedded(database.folder) : server(database);
  if (request.op === "query") return engine.query(request.schema, request.sql, request.values);
  await engine.script(request.sql);
  return none;
}
/** A view of a larger buffer would be copied whole. */
const own = (row: Row): Row => {
  for (const [name, value] of Object.entries(row as Record<string, unknown>)) if (value instanceof Uint8Array) (row as Record<string, unknown>)[name] = new Uint8Array(value);
  return row;
};
port.on("message", (request: WorkerRequest) => {
  void handle(request).then(
    ({ rows, changes }): WorkerAnswer => ({ ok: true, rows: rows.map(own), changes }),
    (error: Error & { code?: string }): WorkerAnswer => ({ ok: false, message: error.message, code: error.code ?? "" }),
  ).then((answer) => {
    port.postMessage(answer);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
});
