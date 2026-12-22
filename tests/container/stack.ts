import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TestClient } from "../fixtures/client.ts";

/** A shell command that asks the database inside the `server` container. */
export const psql = (sql: string) => `psql -X -A -t -h /tmp/newharness-database -U newharness -d newharness -c "${sql}"`;
const root = resolve(import.meta.dirname, "../..");
const docker = (args: string[], input?: string) => execFileSync("docker", args, { encoding: "utf8", cwd: join(root, "apps/server"), stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64e6, ...(input === undefined ? {} : { input }) });
/** A private folder for the settings files, which can hold a database password. It goes when the run ends. */
const settings = mkdtempSync(join(tmpdir(), "nh-stack-"));
process.once("exit", () => rmSync(settings, { recursive: true, force: true }));

/** The sample Compose file, exactly as a person would run it, under its own project name. */
export class Stack {
  readonly project: string;
  readonly port: number;
  readonly #compose: string[];
  constructor(project: string, port: number, env: Record<string, string> = {}, files: string[] = []) {
    this.project = project;
    this.port = port;
    const file = join(settings, `${project}.env`);
    writeFileSync(file, Object.entries({ NH_PORT: String(port), ...env }).map(([name, value]) => `${name}=${value}`).join("\n"));
    const apparmor = docker(["info", "--format", "{{.SecurityOptions}}"]).includes("apparmor");
    this.#compose = ["compose", "-p", project, "--env-file", file, "-f", "compose.yaml", ...(apparmor ? ["-f", "compose.apparmor.yaml"] : []), ...files.flatMap((name) => ["-f", name])];
  }
  compose(...args: string[]): string { return docker([...this.#compose, ...args]); }
  up(): void { this.compose("up", "-d"); }
  /** Removes this test project's own containers and volumes. */
  remove(): void { this.compose("down", "-v"); }
  exec(service: "server" | "network", script: string): { ok: boolean; output: string } {
    try { return { ok: true, output: this.compose("exec", "-T", service, "sh", "-c", script) }; } catch (error) { return { ok: false, output: String((error as { stderr?: string }).stderr) }; }
  }
  container(service: "server" | "network"): string { return `${this.project}-${service}-1`; }
  setupCode(): string { return [...this.compose("logs", "server").matchAll(/Setup code: (\S+)/g)].at(-1)?.[1] ?? ""; }
  async ready(): Promise<void> {
    for (let i = 0; i < 120; i++) {
      if (await new TestClient(this.port).http("GET", "/api/session").then((r) => r.status === 200, () => false)) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`The server did not start:\n${this.compose("logs", "--tail", "40")}`);
  }
  docker(...args: string[]): string { return docker(args); }
}
