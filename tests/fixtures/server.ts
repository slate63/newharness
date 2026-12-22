import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunningCore, startCore } from "../../packages/core/src/index.ts";
import { readConfig } from "../../apps/server/src/config.ts";
import { TestClient } from "./client.ts";
import { FakeModel, type Script } from "./fake-model.ts";

let nextPort = 21_000 + (process.pid % 2000) * 10;

/** The real server, natively: helper process, core and private sockets, on a scripted model. */
export async function startTestServer(options: { script?: Script; env?: Record<string, string>; dir?: string; model?: FakeModel; modelPort?: number } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "nh-srv-"));
  const port = nextPort++;
  const run = mkdtempSync("/tmp/nh-t-");
  mkdirSync(join(dir, "models"), { recursive: true });
  const model = options.model ?? new FakeModel(options.script);
  const backend = await model.listen(options.modelPort ?? 0);
  const modelPort = (backend.address() as { port: number }).port;
  const read = readConfig({
    NH_PORT: String(port), NH_BIND: "127.0.0.1", NH_DATA_DIR: join(dir, "data"), NH_MODELS_DIR: join(dir, "models"), NH_WORKSPACES_DIR: join(dir, "workspaces"), NH_RUN_DIR: run,
    NH_LLAMA_SERVER: "/none", NH_DATABASE: "embedded", NH_MODEL_ADDRESS: `http://127.0.0.1:${modelPort}`, ...options.env,
  });
  if (!read.ok) throw new Error(read.reason);
  const helper: ChildProcess = spawn(process.execPath, [join(import.meta.dirname, "../../packages/nethelper/src/main.ts")], { stdio: "ignore", env: { PATH: process.env.PATH ?? "", NH_HELPER_CONFIG: JSON.stringify(read.config.helper) } });
  const log: string[] = [];
  const core: RunningCore = await startCore({ ...read.config.core, log: (line) => log.push(line) });
  for (let i = 0; i < 100; i++) {
    if (await new TestClient(port).http("GET", "/health").then((r) => r.status === 200, () => false)) break;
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
  const stop = async () => { await core.close(); helper.kill(); backend.closeAllConnections(); backend.close(); };
  return { dir, port, model, modelPort, core, log, setupCode, administrator, stop };
}
export type TestServer = Awaited<ReturnType<typeof startTestServer>>;
