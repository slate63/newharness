import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CoreConfig, DatabaseConfig } from "@newharness/core";
import { checkPublicAddress } from "@newharness/nethelper";

const root = resolve(import.meta.dirname, "../../..");
/** Programs of the image that are not under /app. */
const programs = "/usr/local/lib/newharness";

export type ServerConfig = {
  core: Omit<CoreConfig, "log">;
  helper: { runDir: string; port: number; bind: string; hosts: string[]; homeNetwork: boolean; trustedProxies: string[]; certFile?: string; keyFile?: string; database?: { host: string; port: number } };
  /** Set when the database runs inside this container. */
  postgres: PostgresPlace | null;
};
export type PostgresPlace = { folder: string; programs: string; runDir: string };

type Environment = (name: string) => string | undefined;
type DatabaseChoice = { ok: true; database: DatabaseConfig; address?: { host: string; port: number }; postgres: PostgresPlace | null } | { ok: false; reason: string };
/** NH_DATABASE says where the tables are: in a PostgreSQL server inside this container, or in one the administrator runs. */
function readDatabase(value: Environment, runDir: string, dataDir: string): DatabaseChoice {
  const kind = value("NH_DATABASE") ?? "internal";
  const refuse = (reason: string): DatabaseChoice => ({ ok: false, reason });
  const given = ["HOST", "PORT", "NAME", "USER", "PASSWORD", "PASSWORD_FILE", "TLS", "CA_FILE"].map((name) => `NH_DATABASE_${name}`).filter((name) => value(name));
  if (kind === "embedded") {
    const folder = value("NH_DATABASE_DIR") ?? null;
    return { ok: true, postgres: null, database: { kind: "embedded", folder, ...(folder ? {} : { prefix: `t${createHash("sha256").update(dataDir).digest("hex").slice(0, 12)}_` }) } };
  }
  if (kind === "internal") {
    if (value("NH_DATABASE_HOST")) return refuse(`${given.join(", ")} ${given.length === 1 ? "is" : "are"} for an external database. Set NH_DATABASE=external to use it.`);
    const place = { folder: value("NH_DATABASE_DIR") ?? "/database", programs: value("NH_POSTGRES_PROGRAMS") ?? "/usr/lib/postgresql/18/bin", runDir: "/tmp/newharness-database" };
    return { ok: true, postgres: place, database: { kind: "server", external: false, socket: join(place.runDir, ".s.PGSQL.5432"), name: "newharness", user: "newharness", password: "", tls: null } };
  }
  if (kind !== "external") return refuse("NH_DATABASE must be internal or external.");
  const host = value("NH_DATABASE_HOST");
  if (!host) return refuse("NH_DATABASE=external needs NH_DATABASE_HOST, the name or address of your PostgreSQL server.");
  if (/[\s/@]|:\/\//.test(host)) return refuse("NH_DATABASE_HOST is only a name or address, such as postgres.lan. The port, database and user have settings of their own.");
  const port = Number(value("NH_DATABASE_PORT") ?? 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return refuse("NH_DATABASE_PORT must be a port number.");
  const tls = value("NH_DATABASE_TLS") ?? "on";
  if (!["on", "unverified", "off"].includes(tls)) return refuse("NH_DATABASE_TLS must be on, unverified or off.");
  const read = (name: string): string | undefined => { const file = value(name); return file === undefined ? undefined : readFileSync(file, "utf8"); };
  let password: string;
  let ca: string | undefined;
  try {
    password = read("NH_DATABASE_PASSWORD_FILE")?.replace(/\r?\n$/, "") ?? value("NH_DATABASE_PASSWORD") ?? "";
    ca = read("NH_DATABASE_CA_FILE");
  } catch (error) { return refuse(`A file named in the database settings cannot be read: ${(error as Error).message}`); }
  return {
    ok: true, postgres: null, address: { host, port },
    database: {
      kind: "server", external: true, socket: join(runDir, "database.sock"), name: value("NH_DATABASE_NAME") ?? "newharness", user: value("NH_DATABASE_USER") ?? "newharness", password,
      tls: tls === "off" ? null : { host, verify: tls === "on", ...(ca ? { ca } : {}) },
    },
  };
}

/** Reads the environment once, and refuses a public address that would serve sign-in without encryption. */
export function readConfig(env: NodeJS.ProcessEnv): { ok: true; config: ServerConfig } | { ok: false; reason: string } {
  const value = (name: string) => env[name]?.trim() || undefined;
  const port = Number(value("NH_PORT") ?? 8080);
  const publicUrl = value("NH_PUBLIC_URL") ?? `http://localhost:${port}`;
  const panelUrl = value("NH_PANEL_URL");
  const trustedProxies = (value("NH_TRUSTED_PROXY") ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const certFile = value("NH_CERT_FILE");
  const keyFile = value("NH_KEY_FILE");
  if (Boolean(certFile) !== Boolean(keyFile)) return { ok: false, reason: "Set both NH_CERT_FILE and NH_KEY_FILE, or neither." };
  const address = checkPublicAddress({ publicUrl, hasCertificate: Boolean(certFile), trustedProxies, ...(panelUrl ? { panelUrl } : {}) });
  if (!address.ok) return { ok: false, reason: address.reason };
  // It becomes part of a command that people copy, so nothing in it may mean something to a shell.
  const runnerImage = value("NH_RUNNER_IMAGE") ?? "ghcr.io/slate63/newharness-server:edge";
  if (!/^\w[\w./:@-]{0,299}$/.test(runnerImage)) return { ok: false, reason: "NH_RUNNER_IMAGE must be the name of an image, such as ghcr.io/slate63/newharness-server:edge." };
  // Nothing was said about the address, so the server is open to the home network it is on.
  const homeNetwork = !value("NH_PUBLIC_URL") && !panelUrl && !certFile && trustedProxies.length === 0;
  const firstLimits: Record<string, number> = {};
  for (const [limit, name, most] of [["turns", "NH_JOB_TURNS", 500], ["minutes", "NH_JOB_MINUTES", 10_000], ["runningJobs", "NH_RUNNING_JOBS", 50]] as const) {
    const given = value(name);
    if (given === undefined) continue;
    if (!/^\d+$/.test(given) || Number(given) < 1 || Number(given) > most) return { ok: false, reason: `${name} must be a whole number from 1 to ${most}.` };
    firstLimits[limit] = Number(given);
  }
  const firstModel = value("NH_MODEL_ADDRESS");
  const runDir = value("NH_RUN_DIR") ?? "/run/newharness";
  const dataDir = value("NH_DATA_DIR") ?? "/data";
  const storage = readDatabase(value, runDir, dataDir);
  if (!storage.ok) return storage;
  const workspacesDir = value("NH_WORKSPACES_DIR") ?? "/workspaces";
  // Of a file only itself, because the folder it lies in may well hold other things.
  const ownPlaces = [
    dataDir, workspacesDir, runDir, storage.postgres?.folder, storage.postgres?.runDir, storage.database.kind === "embedded" ? storage.database.folder : null,
    ...["NH_KEY_FILE", "NH_CERT_FILE", "NH_DATABASE_PASSWORD_FILE", "NH_DATABASE_CA_FILE"].map(value),
  ].flatMap((path) => (path ? [resolve(path)] : []));
  return {
    ok: true,
    config: {
      core: {
        dataDir, database: storage.database, workspacesDir, runDir, offeredDir: resolve(value("NH_OFFERED_DIR") ?? "/offered"), ownPlaces,
        webDir: join(root, "apps/web/dist"), skillsDir: join(root, "skills"), guideFile: join(root, "docs/administration.md"),
        origin: address.origin, panelOrigin: panelUrl ? new URL(panelUrl).origin : address.origin, homeNetwork,
        countAddresses: trustedProxies.length > 0, firstModel: firstModel ? { kind: value("NH_MODEL_KIND") ?? "llamacpp", address: firstModel } : null,
        ...(value("NH_SEED") ? { seed: Number(value("NH_SEED")) } : {}),
        updateUrl: value("NH_UPDATE_URL") ?? null,
        firstLimits,
        untriedServices: value("NH_UNTRIED_SERVICES") === "1",
        // It is used only where the command sandbox does not work, and tries itself out first.
        engine: process.platform === "linux" ? { deno: "/usr/local/bin/deno", folder: `${programs}/engine`, start: `${programs}/engine-start` } : null,
        version: (JSON.parse(readFileSync(join(root, "apps/server/package.json"), "utf8")) as { version: string }).version, runnerImage,
      },
      helper: { runDir, port, bind: value("NH_BIND") ?? "0.0.0.0", hosts: address.hosts, homeNetwork, trustedProxies, ...(certFile && keyFile ? { certFile, keyFile } : {}), ...(storage.address ? { database: storage.address } : {}) },
      postgres: storage.postgres,
    },
  };
}
