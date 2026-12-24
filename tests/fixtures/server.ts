import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineConfig } from "../../packages/core/src/workspace/engines/engine-process.ts";
import type { FeatureModule } from "../../packages/core/src/feature.ts";
import { type RunningCore, startCore } from "../../packages/core/src/index.ts";
import { readConfig } from "../../apps/server/src/config.ts";
import { TestClient } from "./client.ts";
import { FakeModel, type Script } from "./fake-model.ts";
import type { FakeWeb } from "./fake-web.ts";

/** Below 32768, where Linux starts handing out ports by itself, and a hundred apart for test files that run side by side. */
let nextPort = 20_000 + (process.pid % 120) * 100;
const claims: string[] = [];
process.once("exit", () => { for (const claim of claims) rmSync(claim, { recursive: true, force: true }); });
/**
 * Takes a port for this file alone, until its process ends. Two files whose processes have fitting numbers begin at the same port, and
 * both can find it free before the server of either listens there.
 */
function isOurs(port: number): boolean {
  const claim = join(tmpdir(), `nh-port-${port}`);
  try {
    mkdirSync(claim);
    claims.push(claim);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}
/** The next port nothing else listens on. */
async function freePort(): Promise<number> {
  for (;;) {
    const port = nextPort++;
    if (!isOurs(port)) continue;
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => { probe.once("error", () => resolve(false)); probe.listen(port, "127.0.0.1", () => resolve(true)); });
    if (!free) continue;
    await new Promise<void>((resolve) => { probe.close(() => resolve()); });
    return port;
  }
}

/** The real server, natively: helper process, core and private sockets, on a scripted model. */
export async function startTestServer(options: { script?: Script; env?: Record<string, string>; dir?: string; model?: FakeModel; modelPort?: number; /** The built-in shell. Without it there is none, on every system. */ engine?: EngineConfig; /** In place of the server's own. */ features?: FeatureModule[]; /** In place of the internet. It ends with the server. */ web?: FakeWeb; /** In place of the interface as it was built. */ webDir?: string } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "nh-srv-"));
  const port = await freePort();
  const run = mkdtempSync(join(tmpdir(), "t-"));
  const model = options.model ?? new FakeModel(options.script);
  const backend = await model.listen(options.modelPort ?? 0);
  const modelPort = (backend.address() as { port: number }).port;
  const read = readConfig({
    NH_PORT: String(port), NH_BIND: "127.0.0.1", NH_DATA_DIR: join(dir, "data"), NH_WORKSPACES_DIR: join(dir, "workspaces"), NH_RUN_DIR: run,
    NH_DATABASE: "embedded", NH_MODEL_ADDRESS: `http://127.0.0.1:${modelPort}`, ...options.env,
  });
  if (!read.ok) throw new Error(read.reason);
  const web = options.web && await options.web.listen();
  const helper: ChildProcess = spawn(process.execPath, ["--import", join(import.meta.dirname, "ends-with-its-test.ts"), join(import.meta.dirname, web ? "helper-with-web.ts" : "../../packages/nethelper/src/main.ts")], {
    stdio: ["pipe", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "", NH_HELPER_CONFIG: JSON.stringify(read.config.helper), ...(web ? { NH_FAKE_WEB: JSON.stringify(web) } : {}) },
  });
  let said = "";
  helper.stderr?.on("data", (chunk: Buffer) => { said = (said + chunk.toString("utf8")).slice(-4000); });
  // The core waits for its helper for ever, so a test would run out of time without a reason.
  const ended = new Promise<never>((_, reject) => { helper.once("close", (code) => reject(new Error(`The network helper of the test server on port ${port} ended with ${code}.\n${said}`))); });
  ended.catch(() => undefined);
  // The core would look for it at once, and then only every quarter of a second.
  for (const until = Date.now() + 5000; !existsSync(join(run, "control.sock")) && helper.exitCode === null && Date.now() < until;) await new Promise((r) => setTimeout(r, 5));
  const log: string[] = [];
  let core: RunningCore;
  try { core = await Promise.race([startCore({ ...read.config.core, engine: options.engine ?? null, ...(options.webDir !== undefined && { webDir: options.webDir }), log: (line) => log.push(line) }, options.features), ended]); } catch (error) {
    helper.kill();
    options.web?.close();
    backend.closeAllConnections();
    backend.close();
    throw Object.assign(error as Error, { log });
  }
  const until = Date.now() + 15_000;
  for (;;) {
    const late = new Promise<false>((r) => { setTimeout(r, 2000, false).unref(); });
    if (await Promise.race([new TestClient(port).http("GET", "/health").then((r) => r.status === 200, () => false), late])) break;
    if (Date.now() > until) { helper.kill(); options.web?.close(); throw new Error(`The test server did not answer on port ${port}. Its helper ${helper.exitCode === null ? "still runs" : `ended with ${helper.exitCode}`}.\n${log.join("\n")}`); }
    await new Promise((r) => setTimeout(r, 50));
  }
  const setupCode = () => /Setup code: (\S+)/.exec(log.findLast((line) => line.startsWith("Setup code")) ?? "")?.[1] ?? "";
  const administrator = async (username = "ada") => {
    const client = new TestClient(port);
    const state = await client.signIn("setup", { code: setupCode(), username, password: client.password });
    if (state.state !== "signed-in") throw new Error(state.problem);
    await client.connect();
    for (let i = 0; i < 100 && !(await client.call("models.connections", {})).some((c) => c.models.length); i++) await new Promise((r) => setTimeout(r, 30));
    return client;
  };
  const stop = async () => { await core.close(); helper.kill(); options.web?.close(); backend.closeAllConnections(); backend.close(); };
  return { dir, port, model, modelPort, core, log, setupCode, administrator, stop };
}
export type TestServer = Awaited<ReturnType<typeof startTestServer>>;
