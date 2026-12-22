/** Runs the server natively for development. Not confined: use the container for anything real. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { startCore } from "@newharness/core";
import { readConfig } from "./config.ts";

const root = resolve(import.meta.dirname, "../../..");
const data = process.env.NH_DEV_DIR ?? join(root, ".data/dev");
const runDir = process.env.NH_RUN_DIR ?? join("/tmp", `nh-dev-${process.getuid?.()}-${process.env.NH_PORT ?? 8080}`);
const homebrew = "/opt/homebrew/bin/llama-server";
for (const folder of [data, runDir]) mkdirSync(folder, { recursive: true, mode: 0o700 });
const result = readConfig({
  NH_DATA_DIR: join(data, "data"), NH_MODELS_DIR: join(root, ".data/models"), NH_WORKSPACES_DIR: join(data, "workspaces"), NH_BIND: "127.0.0.1", NH_DATABASE: "embedded", NH_DATABASE_DIR: join(data, "database"),
  ...(existsSync(homebrew) ? { NH_LLAMA_SERVER: homebrew } : {}), ...process.env, NH_RUN_DIR: runDir,
});
if (!result.ok) {
  console.error(result.reason);
  process.exit(78);
}
const helper = spawn(process.execPath, [join(root, "packages/nethelper/src/main.ts")], { stdio: "inherit", env: { ...process.env, NH_HELPER_CONFIG: JSON.stringify(result.config.helper) } });
const core = await startCore({ ...result.config.core, log: (line) => console.log(line) });
const close = () => void core.close().finally(() => { helper.kill(); process.exit(0); });
process.on("SIGINT", close);
process.on("SIGTERM", close);
helper.once("exit", close);
