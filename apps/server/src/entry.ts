/**
 * Starts the server's processes, each in its own confinement, and stops them together. It has no other logic.
 *
 * NH_ROLE=core     the core, in a container that has no network (the sample Compose file)
 * NH_ROLE=network  the network helper alone
 * unset            both in one container; the core then gets a network namespace of its own or, where the kernel gives none, a filter
 *                  that refuses every network call
 *
 * NH_NETWORK_ISOLATION=optional lets one container run on a kernel that has neither. The core and PostgreSQL are then not kept off the
 * network by the kernel. Such a kernel has no command sandbox either, so nothing a model writes is run there.
 *
 * With NH_DATABASE=internal, the default, PostgreSQL runs beside the core and is reached over a private socket.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { readConfig } from "./config.ts";
import { confinedCommand, keepOut, withoutNetwork } from "./confine.ts";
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
function works(confine: typeof withoutNetwork): { ok: boolean; reason: string } {
  const [program = "", ...args] = confine(["true"]);
  const { status, stderr, error } = spawnSync(program, args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
  return { ok: status === 0, reason: stderr?.trim() || error?.message || "" };
}
const hasNetwork = Object.values(networkInterfaces()).flat().some((entry) => entry && !entry.internal);
const isolation = process.env.NH_NETWORK_ISOLATION || "required";
if (isolation !== "required" && isolation !== "optional") refuse(`NH_NETWORK_ISOLATION must be "required" or "optional", not "${isolation}".`);
let filtered = false;
if (role !== "network" && hasNetwork) {
  const filter = works(withoutNetwork);
  filtered = filter.ok;
  if (!filter.ok && isolation === "required") refuse(`this host cannot keep the part that holds your data off the network inside one container (${filter.reason}). Add -e NH_NETWORK_ISOLATION=optional to run it in one container all the same, or run it as two containers, which is safer. Both are under "On a NAS" in README.md.`);
}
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
  let command = [process.execPath, "--disable-warning=ExperimentalWarning", join(import.meta.dirname, "core-main.ts")];
  if (hasNetwork) {
    if (works(confinedCommand).ok) command = confinedCommand(command);
    else if (!filtered) console.warn("This host cannot keep the core off the network, and NH_NETWORK_ISOLATION=optional allows that. Two containers are safer; see \"On a NAS\" in README.md.");
    else {
      command = withoutNetwork(command);
      console.log("This host gives the container no network namespace, so the core is kept off the network by a system call filter.");
    }
  }
  if (!stopping) start(command, { NH_CORE_CONFIG: JSON.stringify(core) });
}
