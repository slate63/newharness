/**
 * The program that interprets one command. The core starts it with Deno, which gives it no right but to read its own folder, and it gives that
 * up as well. Then it says that it is ready, the core takes away the last means of the kernel, and only after that says what to do. From then
 * on this program does nothing but read its input and write its output, waiting for each.
 */
import type { EngineStart } from "@newharness/protocol/engine";
import { runGit } from "./git.ts";
import { startPython } from "./python.ts";
import { runShell } from "./shell.ts";
import { Gone, Wire } from "./wire.ts";

const needsIn = (list: string) => Object.fromEntries(Object.entries(JSON.parse(list) as Record<string, { needs: string[] }>).map(([name, { needs }]) => [name, needs]));

const wire = new Wire({ read: (into) => Deno.stdin.readSync(into) ?? 0, write: (from) => Deno.stdout.writeSync(from) });

// Parts of the shell look for settings in the environment, which this program may not read and which holds nothing for them.
Object.defineProperty(process, "env", { value: {} });
const [role] = Deno.args;
const here = new URL(".", import.meta.url).href.replace(/\/$/, "");
const python = role === "python" ? await startPython(here, wire, needsIn(Deno.readTextFileSync(new URL("wheels.json", import.meta.url)))) : undefined;

// Read now, while files can still be opened.
new Date().getTimezoneOffset();
Deno.permissions.revokeSync({ name: "read" });
wire.say({ type: "ready", version: Deno.version.deno });

function next(): EngineStart {
  const { message } = wire.hear();
  if (message.type !== "start" || message.role !== role) Deno.exit(2);
  return message;
}
// One command can call Python more than once.
if (python) try { for (;;) wire.say(python(next())); } catch (error) { if (error instanceof Gone) Deno.exit(0); throw error; }

const start = next();
if (role === "git") {
  // These would work in threads of their own, which this process may not start. The library has its own way without them.
  for (const [holder, name] of [[crypto, "subtle"], [globalThis, "CompressionStream"], [globalThis, "DecompressionStream"]] as const) Object.defineProperty(holder, name, { value: undefined });
  wire.say({ type: "result", ...await runGit(start, wire.ask) });
  Deno.exit(0);
}
if (start.command === undefined) Deno.exit(2);
const done = await runShell({ ...start, command: start.command }, wire.ask);
if (role === "check") {
  const open: string[] = [];
  for (const [name, act] of [
    ["open a file", () => Deno.openSync("/etc/hostname")], ["connect", () => Deno.connect({ hostname: "127.0.0.1", port: 8080 })], ["start a program", () => new Deno.Command("/bin/true").outputSync()],
  ] as const) try { await act(); open.push(name); } catch { /* As it should be. */ }
  done.errors = open.join(" and ");
}
wire.say(done);
Deno.exit(0);
