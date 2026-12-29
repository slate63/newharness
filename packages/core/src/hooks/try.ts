import type { Result } from "@newharness/protocol";
import { capText } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { inWorkspace } from "../workspace/in-workspace.ts";
import { tellAddress } from "./address.ts";
import { runCommand } from "./command.ts";
import type { HookAnswer } from "./format.ts";
import { hooksOf } from "./store.ts";
import type { Happened } from "./told.ts";

const longestSeconds = 60;
const madeUp = (tool: string): Happened => ({
  root: { id: "try", title: "Trying this out", incognito: false }, prompt: "This is only a try.", state: "ok", reply: "This is only a try.", question: "This is only a try.",
  call: { id: "try", name: tool, paths: ["/workspace/example.txt"], args: tool === "run" ? { command: "true" } : tool === "call_tool" ? { name: "example.tool", arguments: {} } : { path: "/workspace/example.txt" }, result: "This is only a try." },
});

/** Does what a hook says once, with something made up. It passes the same gates as in earnest: it is agreed to as it is now, and a command runs only in a workspace that the person trusts. */
export async function tryHook(s: Services, space: UserSpace, id: string, workspaceId: string | undefined): Promise<Result<"hooks.try">> {
  const hook = hooksOf(s).get(space, id);
  if (hook.state !== "ready") throw new UserError("refused", hook.why || "Look at this hook and agree to it first.");
  const { action, point, tools } = hook;
  if (action.kind === "note") return { ok: true, seconds: 0, text: action.text };
  if (action.kind === "refuse") return { ok: true, seconds: 0, text: `Refused by the rule "${hook.name}": ${action.reason}` };
  if (action.kind === "helper") return { ok: true, seconds: 0, text: "This is tried out in agent work." };
  const { call, ...rest } = madeUp(tools[0] ?? "edit");
  const happened: Happened = { ...rest, ...(point === "before-tool" || point === "after-tool" ? { call: call as NonNullable<Happened["call"]> } : {}) };
  const seconds = Math.min(longestSeconds, hook.seconds ?? longestSeconds), signal = AbortSignal.timeout(seconds * 1000), began = performance.now();
  let answer: HookAnswer & { output?: string; late?: true };
  if (action.kind === "command") {
    if (!workspaceId) throw new UserError("invalid", "Choose a workspace you trust to try this in.");
    answer = await inWorkspace(s, space, workspaceId, (workspace) => runCommand(workspace, hook, happened, { signal, timeoutMs: seconds * 1000 }));
  } else {
    try { answer = await tellAddress(s, space, hook, happened, signal); } catch (error) { if (!signal.aborted) throw error; answer = { late: true }; }
  }
  const { refuse, text, failed, output = "" } = answer;
  const said = answer.late ? `It did not finish in ${seconds} seconds.` : failed !== undefined ? [failed, output].filter(Boolean).join("\n") : refuse !== undefined ? `Refused: ${refuse}` : (text ?? output);
  return { ok: !answer.late && failed === undefined, seconds: Math.round((performance.now() - began) / 100) / 10, text: capText(said.trim(), 1000, "").text };
}
