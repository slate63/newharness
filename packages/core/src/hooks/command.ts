import { randomBytes } from "node:crypto";
import type { Workspace } from "../workspace/workspace.ts";
import type { HookAnswer } from "./format.ts";
import type { HeldHook } from "./store.ts";
import { answerOf, type Happened, inputOf } from "./told.ts";

const mostRead = 64 * 1024;
export const noPlace = "Needs the command sandbox, which this server does not have.";

/**
 * Runs a command where the workspace runs all others, without any host. What happened is its standard input. The files for it lie in `/tmp`, where
 * the model's commands write too, so they are made and read by the workspace's own functions, which follow no link, under a name nobody can guess.
 */
export async function runCommand(workspace: Workspace, hook: HeldHook, happened: Happened, options: { signal: AbortSignal; timeoutMs: number }): Promise<HookAnswer & { output: string; late?: true }> {
  if (hook.action.kind !== "command") throw new Error("Not a command.");
  if (workspace.commands.engine === "none") return { failed: noPlace, output: "" };
  if (workspace.commands.device) return runElsewhere(workspace, hook, hook.action.command, happened, options);
  const file = `/tmp/hooks/${randomBytes(16).toString("hex")}`;
  const [told, wrong] = [`${file}.json`, `${file}.err`];
  try {
    await workspace.writeText(told, JSON.stringify(inputOf(hook, happened, false)), { base: null });
    const { exitCode, output, timedOut } = await workspace.run(`{ ${hook.action.command}\n} < ${told} 2> ${wrong}`, { ...options, network: false });
    if (timedOut) return { late: true, output: "" };
    const errors = (await workspace.readEnd(wrong, mostRead).catch(() => undefined))?.bytes.toString("utf8") ?? "";
    return { ...answerOf(hook, exitCode ?? 1, output.slice(0, mostRead), errors), output: [output, errors].filter((text) => text.trim()).join("\n").slice(0, mostRead) };
  } finally {
    for (const path of [told, wrong]) await workspace.remove(path).catch(() => { /* It was never made. */ });
  }
}

/**
 * On another computer `/tmp` is another folder than the one that the file functions see. So what happened goes inside the command, and what it writes
 * to its error output comes back behind a mark that nobody can guess.
 */
async function runElsewhere(workspace: Workspace, hook: HeldHook, command: string, happened: Happened, options: { signal: AbortSignal; timeoutMs: number }): Promise<HookAnswer & { output: string; late?: true }> {
  const mark = randomBytes(16).toString("hex");
  const told = Buffer.from(JSON.stringify(inputOf(hook, happened, false))).toString("base64").match(/.{1,1000}/g) ?? [];
  const script = [
    "wrong=$(mktemp) told=$(mktemp)", `base64 -d > "$told" <<'${mark}'`, ...told, mark,
    // In a shell of its own, so that `exit` ends only the command.
    `( ${command}`, `) < "$told" 2> "$wrong"`, "code=$?", `printf '\\n%s\\n' ${mark}`, `tail -c ${mostRead} "$wrong"`, 'rm -f "$wrong" "$told"', "exit $code",
  ].join("\n");
  const { exitCode, output: all, timedOut } = await workspace.run(script, { ...options, network: false, quiet: true });
  if (timedOut) return { late: true, output: "" };
  const at = all.lastIndexOf(`\n${mark}`);
  const output = at < 0 ? all : all.slice(0, at), errors = at < 0 ? "" : all.slice(at + mark.length + 2);
  return { ...answerOf(hook, exitCode ?? 1, output.slice(0, mostRead), errors), output: [output, errors].filter((text) => text.trim()).join("\n").slice(0, mostRead) };
}
