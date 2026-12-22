/** Which PostgreSQL the core keeps its records in. */
export type DatabaseConfig =
  /** A server reached over a private socket: the one inside the container, or an external one through the network helper. */
  | {
    kind: "server"; external: boolean; socket: string; name: string; user: string; password: string;
    /** `host` is the name the certificate must carry. Null: no encryption, for the server inside the container or by the administrator's choice. */
    tls: { host: string; verify: boolean; ca?: string } | null;
  }
  /** An engine inside this process, for development and tests. Without a folder it is kept in memory. */
  | { kind: "embedded"; folder: string | null; /** Put before every schema name, so that tests can share one engine. */ prefix?: string };

export type WorkerRequest =
  | { op: "query"; schema: string; sql: string; values: Value[] }
  /** Several statements without values, in the schema that is current. */
  | { op: "script"; sql: string }
  | { op: "close" };
export type WorkerAnswer = { ok: true; rows: Row[]; changes: number } | { ok: false; message: string; code: string };
export type Value = string | number | null | Uint8Array;
export type Row = Record<string, string | number | null>;
export type WorkerSetup = { database: DatabaseConfig; signal: SharedArrayBuffer; exclusive: boolean };
