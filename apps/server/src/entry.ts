/**
 * Starts the server's processes, each in its own confinement, and stops them together. It has no other logic.
 *
 * NH_ROLE=core     the core, in a container that has no network (the sample Compose file)
 * NH_ROLE=network  the network helper alone
 * NH_ROLE=runner   no server: a computer that carries out commands for one, with a network helper of its own that listens nowhere
 * unset            both in one container; the core then gets a network namespace of its own or, where the kernel gives none, a filter
 *                  that refuses every network call. A kernel with neither is said in the log
 *
 * With NH_DATABASE=internal, the default, PostgreSQL runs beside the core and is reached over a private socket.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { readConfig, type ServerConfig } from "./config.ts";
import { confinedCommand, keepOut, keptOut, withoutNetwork } from "./confine.ts";
import { createDatabase, preparePostgres, startPostgres, stopPostgres } from "./postgres.ts";
import { readRunnerConfig, type RunnerConfig } from "./runner-config.ts";

const role = process.env.NH_ROLE ?? "all";
const refuse: (reason: string) => never = (reason) => {
  console.error(`The ${role === "runner" ? "runner" : "server"} will not start: ${reason}`);
  process.exit(78);
};
const children: ChildProcess[] = [];
let database: ChildProcess | undefined;
let stopping = false;
const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;
function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  // A child that is given an input is told by its end, because a signal would only reach the program that confines it.
  for (const child of children) if (child.stdin) child.stdin.end(); else child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 25_000).unref();
  // The database goes last, once nothing uses it any more.
  void Promise.all(children.map((child) => (ended(child) ? undefined : new Promise((done) => { child.once("exit", done); }))))
    .then(() => (database ? stopPostgres(database) : undefined)).then(() => process.exit(code));
}
const start = (command: string[], env: Record<string, string>, input: "inherit" | "pipe" = "inherit") => {
  const [program = "", ...args] = command;
  const child = spawn(program, args, { stdio: [input, "inherit", "inherit"], env: { PATH: process.env.PATH ?? "", HOME: "/tmp", NODE_ENV: "production", ...env } });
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
/** Whether this host can run a command confined in this way. */
function works(confine: typeof withoutNetwork): boolean {
  const [program = "", ...args] = confine(["true"]);
  return spawnSync(program, args, { stdio: "ignore", env: { PATH: process.env.PATH ?? "" } }).status === 0;
}
const hasNetwork = Object.values(networkInterfaces()).flat().some((entry) => entry && !entry.internal);
const helperFile = join(import.meta.dirname, "../../../packages/nethelper/src/main.ts");

async function startServer({ core, helper, postgres }: ServerConfig): Promise<void> {
  if (role !== "network") for (const folder of [core.dataDir, core.workspacesDir, ...(postgres ? [postgres.folder] : [])]) ensureWritable(folder);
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
  if (role !== "core" && !stopping) start([process.execPath, helperFile], { ...keepOut, NH_HELPER_CONFIG: JSON.stringify(helper) });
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
}

function startRunner({ dataDir, helper, holder }: RunnerConfig): void {
  ensureWritable(dataDir);
  // Whatever keeps the holder off the network is less than what its commands need, so without it they could not be confined either.
  const [program = "", ...args] = confinedCommand(["true"]);
  const tried = spawnSync(program, args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
  if (tried.status !== 0) {
    console.error(`This computer cannot confine commands: ${(tried.stderr?.trim() || tried.error?.message || "no reason was given").replace(/\.$/, "")}.`);
    process.exit(78);
  }
  start([process.execPath, helperFile], { ...keepOut, NH_HELPER_CONFIG: JSON.stringify(helper) });
  start(confinedCommand(keptOut(["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "../../../packages/holder/src/main.ts")])), { NH_HOLDER_CONFIG: JSON.stringify(holder) }, "pipe");
}

if (role === "runner") {
  const result = readRunnerConfig(process.env);
  if (!result.ok) refuse(result.reason);
  startRunner(result.config);
} else {
  const result = readConfig(process.env);
  if (!result.ok) refuse(result.reason);
  await startServer(result.config);
}
