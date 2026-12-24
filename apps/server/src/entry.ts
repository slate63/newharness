/**
 * Starts the server's processes, each in its own confinement, and stops them together. It has no other logic.
 *
 * NH_ROLE=core     the core, in a container that has no network (the sample Compose file)
 * NH_ROLE=network  the network helper alone
 * unset            both in one container; the core then gets a network namespace of its own or, where the kernel gives none, a filter
 *                  that refuses every network call. A kernel with neither is said in the log
 *
 * With NH_DATABASE=internal, the default, PostgreSQL runs beside the core and is reached over a private socket.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { readConfig } from "./config.ts";
import { confinedCommand, keepOut, keptOut, withoutNetwork } from "./confine.ts";
import { createDatabase, preparePostgres, startPostgres, stopPostgres } from "./postgres.ts";

const refuse = (reason: string): never => {
  console.error(`The server will not start: ${reason}`);
  process.exit(78);
};
const result = readConfig(process.env);
if (!result.ok) refuse(result.reason);
const { core, helper, postgres } = (result as Extract<typeof result, { ok: true }>).config;
const role = process.env.NH_ROLE ?? "all";
const children: ChildProcess[] = [];
let database: ChildProcess | undefined;
let stopping = false;
const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 25_000).unref();
  // The database goes last, once nothing uses it any more.
  void Promise.all(children.map((child) => (ended(child) ? undefined : new Promise((done) => { child.once("exit", done); }))))
    .then(() => (database ? stopPostgres(database) : undefined)).then(() => process.exit(code));
}
const start = (command: string[], env: Record<string, string>) => {
  const [program = "", ...args] = command;
  const child = spawn(program, args, { stdio: "inherit", env: { PATH: process.env.PATH ?? "", HOME: "/tmp", NODE_ENV: "production", ...env } });
  children.push(child);
  // One process ending ends the container, so Docker restarts the whole.
  child.once("exit", (code) => stop(code ?? 1));
};
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

/** Trying is the only sure test: on network storage the permissions shown are not always the ones that count. */
function ensureWritable(folder: string): void {
  const probe = join(folder, `.newharness-${process.pid}`);
  try { writeFileSync(probe, ""); rmSync(probe); } catch (error) {
    refuse(`${folder} cannot be written by user ${process.getuid?.()}:${process.getgid?.()} (${(error as NodeJS.ErrnoException).code}). Give that user the folder, or set NH_USER to the folder's owner; see "Folders and network storage" in docs/administration.md.`);
  }
}
if (role !== "network") for (const folder of [core.dataDir, core.workspacesDir, ...(postgres ? [postgres.folder] : [])]) ensureWritable(folder);
/** Whether this host can run a command confined in this way. */
function works(confine: typeof withoutNetwork): boolean {
  const [program = "", ...args] = confine(["true"]);
  return spawnSync(program, args, { stdio: "ignore", env: { PATH: process.env.PATH ?? "" } }).status === 0;
}
const hasNetwork = Object.values(networkInterfaces()).flat().some((entry) => entry && !entry.internal);
const filtered = role !== "network" && hasNetwork && works(withoutNetwork);
if (role !== "network" && postgres) {
  // PostgreSQL can start programs when the core asks it to, so where there is a network it is kept off it too.
  const prepared = await preparePostgres(postgres, filtered ? withoutNetwork : undefined);
  if (!prepared.ok) refuse(prepared.reason);
  else if (!stopping) {
    const child = startPostgres(prepared);
    database = child;
    child.once("exit", () => { if (!stopping) console.error("The database inside the container ended. What it said is above."); stop(1); });
    if (!(await createDatabase(postgres, prepared.env, () => stopping || ended(child))) && !stopping) { console.error("The database inside the container cannot be used."); stop(1); }
  }
}
if (role !== "core" && !stopping) start([process.execPath, join(import.meta.dirname, "../../../packages/nethelper/src/main.ts")], { ...keepOut, NH_HELPER_CONFIG: JSON.stringify(helper) });
if (role !== "network" && !stopping) {
  let command = keptOut(["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "core-main.ts")]);
  if (hasNetwork) {
    if (works(confinedCommand)) command = confinedCommand(command);
    else if (filtered) {
      command = withoutNetwork(command);
      console.log("This host gives the container no network namespace, so the core is kept off the network by a system call filter.");
    } else {
      // Such a kernel has no command sandbox either. What a model writes can only be interpreted there, in a process that may open nothing.
      console.warn("This host's kernel cannot keep the part that holds your data off the network. The server works, and still sends everything through its logged way out. For the extra protection add --cap-add SYS_ADMIN; see \"On a NAS\" in README.md.");
    }
  }
  if (!stopping) start(command, { NH_CORE_CONFIG: JSON.stringify(core) });
}
