import { type ChildProcess, spawn, type SpawnOptions, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { PostgresPlace } from "./config.ts";
import { keepOut } from "./confine.ts";

type Prepared = { ok: true; command: string[]; env: Record<string, string> } | { ok: false; reason: string };
type Finished = { status: number | null; output: string; errors: string };

/** Runs a short program to its end without holding up anything else, so that a stop is heard meanwhile. */
function finish(program: string, args: string[], options: SpawnOptions = {}): Promise<Finished> {
  return new Promise((done) => {
    const child = spawn(program, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => { output += text; });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => { errors += text; });
    child.once("error", (error) => done({ status: null, output, errors: error.message }));
    child.once("close", (status) => done({ status, output, errors }));
  });
}

/** PostgreSQL wants its user to have a name. A container run as another user, such as the owner of a NAS folder, has none. */
function nameFor(runDir: string): Record<string, string> {
  try { userInfo(); return {}; } catch { /* no entry for this user */ }
  const [passwd, group] = [join(runDir, "passwd"), join(runDir, "group")];
  writeFileSync(passwd, `newharness:x:${process.getuid?.()}:${process.getgid?.()}::/tmp:/bin/false\n`);
  writeFileSync(group, `newharness:x:${process.getgid?.()}:\n`);
  return { LD_PRELOAD: "libnss_wrapper.so", NSS_WRAPPER_PASSWD: passwd, NSS_WRAPPER_GROUP: group };
}

/**
 * Two servers on one folder would destroy the database. PostgreSQL's own check looks for a process, and does not see into another
 * container. This lock is on the open file, which this process keeps for as long as it lives; it also holds between machines over NFS.
 */
function lock(folder: string): string | undefined {
  const file = openSync(join(folder, ".lock"), "a", 0o600);
  const taken = spawnSync("flock", ["--nonblock", "--conflict-exit-code", "75", "3"], { stdio: ["ignore", "ignore", "pipe", file], encoding: "utf8" });
  if (taken.status === 0) return undefined;
  return taken.status === 75
    ? `another server is using the database folder ${folder}. Each server needs one of its own.`
    : `the database folder ${folder} cannot be locked (${taken.stderr?.trim() || taken.error?.message}). It must be on storage that supports locks, such as a local disk or NFS 4.`;
}

const isPrivate = (folder: string) => (statSync(folder).mode & 0o027) === 0;

/**
 * Whether PostgreSQL's demand for a private folder can be met here. A folder that was merely opened up is made private again. Storage with
 * access lists of its own, as on many NAS systems, goes on showing what it likes; being able to read and write it is then enough.
 */
function canBePrivate(folder: string, data: string | undefined): boolean {
  if (data) {
    if (isPrivate(data)) return true;
    try { chmodSync(data, 0o700); } catch { /* the storage does not allow it */ }
    return isPrivate(data);
  }
  const probe = mkdtempSync(join(folder, ".newharness-"));
  try { return isPrivate(probe); } finally { rmSync(probe, { recursive: true, force: true }); }
}

/** Makes the database's folder on the first start, and gives the command that runs it. It listens on a private socket only. */
export async function preparePostgres(place: PostgresPlace, confine: (command: readonly string[]) => string[] = (command) => [...command]): Promise<Prepared> {
  const { folder, programs, runDir } = place;
  const refuse = (reason: string): Prepared => ({ ok: false, reason });
  if (!existsSync(join(programs, "postgres"))) return refuse(`PostgreSQL is not in ${programs}. Use the Docker image, or an external database.`);
  const data = join(folder, "postgres");
  const present = statSync(data, { throwIfNoEntry: false });
  if (present && present.uid !== process.getuid?.()) {
    return refuse(`the database in ${folder} belongs to user ${present.uid}, and the server now runs as user ${process.getuid?.()}. Set NH_USER back, or change the owner of the files; see "Changing the user" in docs/administration.md.`);
  }
  const problem = lock(folder);
  if (problem) return refuse(problem);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  chmodSync(runDir, 0o700);
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", LC_ALL: "C.UTF-8", TZ: "UTC", ...nameFor(runDir) };
  // Nobody can look into the database's processes either.
  env.LD_PRELOAD = [env.LD_PRELOAD, keepOut.LD_PRELOAD].filter(Boolean).join(":");
  try {
    if (!canBePrivate(folder, present ? data : undefined)) {
      env.LD_PRELOAD += ":/usr/local/lib/newharness/open-folder.so";
      env.NH_OPEN_FOLDER = data;
      console.warn(`The storage of ${folder} decides itself who can open files, so the server cannot make the database private. It works, but check on the storage that only the right people can open that folder.`);
    }
  } catch (error) { return refuse(`the database folder ${folder} cannot be used: ${(error as Error).message}`); }
  const version = /postgres \(PostgreSQL\) (\d+)/.exec((await finish(join(programs, "postgres"), ["--version"], { env })).output)?.[1];
  if (present) {
    let made: string;
    try { made = readFileSync(join(data, "PG_VERSION"), "utf8").trim(); } catch (error) { return refuse(`the database in ${folder} cannot be read: ${(error as Error).message}`); }
    if (made !== version) return refuse(`the database was made by PostgreSQL ${made} and this image has ${version}. Start the older image, make a database backup, and restore it here; see "Upgrade" in docs/administration.md.`);
  } else {
    // Made beside its final place, so that a first start that breaks off leaves nothing half done.
    const making = join(folder, "postgres.new");
    try {
      rmSync(making, { recursive: true, force: true });
      const made = await finish(join(programs, "initdb"), ["--pgdata", making, "--username", "newharness", "--encoding", "UTF8", "--locale-provider", "builtin", "--builtin-locale", "C.UTF-8", "--locale", "C.UTF-8", "--auth", "trust", "--data-checksums", "--no-instructions"], { env });
      if (made.status !== 0) return refuse(`the database could not be made in ${folder}. The folder must be on storage with Unix owners, such as a local disk or NFS; a Windows share (SMB) does not work. PostgreSQL said: ${made.errors.trim().split("\n").slice(-4).join(" ")}`);
      renameSync(making, data);
    } catch (error) { return refuse(`the database could not be made in ${folder}: ${(error as Error).message}`); }
  }
  const settings = {
    listen_addresses: "", unix_socket_directories: runDir, unix_socket_permissions: "0700", max_connections: "20", shared_buffers: "64MB", max_wal_size: "512MB",
    // Statements can hold what people wrote, so none is ever put in the log.
    log_min_error_statement: "panic", log_min_messages: "warning", log_error_verbosity: "terse", log_checkpoints: "off", cluster_name: "newharness",
  };
  return { ok: true, command: [...confine([join(programs, "postgres")]), "-D", data, ...Object.entries(settings).flatMap(([name, setting]) => ["-c", `${name}=${setting}`])], env };
}

export function startPostgres(prepared: Extract<Prepared, { ok: true }>): ChildProcess {
  const [program = "", ...args] = prepared.command;
  return spawn(program, args, { stdio: "inherit", env: prepared.env });
}

/** Waits for PostgreSQL, which may be repairing itself after a sudden stop, and makes the database the core opens if there is none. */
export async function createDatabase(place: PostgresPlace, env: Record<string, string>, giveUp: () => boolean): Promise<boolean> {
  const ask = (sql: string) => finish(join(place.programs, "psql"), ["-X", "-A", "-t", "-h", place.runDir, "-U", "newharness", "-d", "postgres", "-c", sql], { env, timeout: 10_000 });
  // A repair can take minutes. It ends, or PostgreSQL does, so there is no limit here.
  while (!giveUp()) {
    const found = await ask("SELECT 1 FROM pg_database WHERE datname = 'newharness'");
    if (found.status === 0) return found.output.trim() === "1" || (await ask("CREATE DATABASE newharness")).status === 0;
    await new Promise((done) => { setTimeout(done, 300); });
  }
  return false;
}

/** SIGINT asks PostgreSQL to finish at once and cleanly, without waiting for anyone to disconnect. */
export function stopPostgres(child: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) { done(); return; }
    child.once("exit", () => done());
    child.kill("SIGINT");
  });
}
