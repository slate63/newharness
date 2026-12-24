/**
 * The program that interprets one command. The core starts it with Deno, which gives it no right but to read its own folder, and it gives that
 * up as well. Then it says that it is ready, the core takes away the last means of the kernel, and only after that says what to do. From then
 * on this program does nothing but read its input and write its output, waiting for each.
 */
import { runShell } from "./shell.ts";
import { Wire } from "./wire.ts";

const wire = new Wire({ read: (into) => Deno.stdin.readSync(into) ?? 0, write: (from) => Deno.stdout.writeSync(from) });

// Parts of the shell look for settings in the environment, which this program may not read and which holds nothing for them.
Object.defineProperty(process, "env", { value: {} });
// Read now, while files can still be opened.
new Date().getTimezoneOffset();
Deno.permissions.revokeSync({ name: "read" });
wire.say({ type: "ready", version: Deno.version.deno });

const { message } = wire.hear();
if (message.type !== "start" || message.role !== Deno.args[0] || message.role === "python" || message.command === undefined) Deno.exit(2);
const done = await runShell({ ...message, command: message.command }, wire.ask);
if (message.role === "check") {
  const open: string[] = [];
  for (const [name, act] of [
    ["open a file", () => Deno.openSync("/etc/hostname")], ["connect", () => Deno.connect({ hostname: "127.0.0.1", port: 8080 })], ["start a program", () => new Deno.Command("/bin/true").outputSync()],
  ] as const) try { await act(); open.push(name); } catch { /* As it should be. */ }
  done.errors = open.join(" and ");
}
wire.say(done);
Deno.exit(0);
