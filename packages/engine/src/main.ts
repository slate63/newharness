/**
 * The program that interprets one command. The core starts it with Deno, which gives it no right but to read its own folder, and it gives that
 * up as well. Then it says that it is ready, the core takes away the last means of the kernel, and only after that says what to do. From then
 * on this program does nothing but read its input and write its output, waiting for each.
 */
import { runShell } from "./shell.ts";
import { Wire } from "./wire.ts";

const wire = new Wire({ read: (into) => Deno.stdin.readSync(into) ?? 0, write: (from) => Deno.stdout.writeSync(from) });

// Read now, while files can still be opened.
new Date().getTimezoneOffset();
Deno.permissions.revokeSync({ name: "read" });
wire.say({ type: "ready", version: Deno.version.deno });

const { message } = wire.hear();
if (message.type !== "start" || message.role !== Deno.args[0] || message.role !== "shell" || message.command === undefined) Deno.exit(2);
wire.say(await runShell({ ...message, command: message.command }, wire.ask));
Deno.exit(0);
