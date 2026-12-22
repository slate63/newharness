import { z } from "zod";
import type { Engine } from "../conversation/engine.ts";
import { decide } from "../permissions/permissions.ts";
import type { UserSpaces } from "../users/space.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { defineTool } from "./tool.ts";

const brief = (task: string) => `${task}\n\n<notice>You are doing one part of a larger job for another assistant, in the same workspace. You cannot see its conversation. Do the part above and nothing more. End with a report it can rely on: what you did or found, exact file names, and anything unfinished.</notice>`;

export const delegateTool = (spaces: UserSpaces, workspaces: Workspaces, engine: () => Engine) => defineTool({
  name: "delegate",
  description: "Give a self-contained subtask to a helper with a fresh memory, such as searching widely or a separate change. Say everything it needs to know. You get back only its report.",
  kinds: ["agent"],
  parameters: z.object({ task: z.string().min(1).max(20_000) }),
  run: async ({ task }, context) => {
    const space = spaces.get(context.userId);
    const parent = space.conversation(context.conversation.id);
    if (decide({ kind: "delegate" }, parent.mode) === "block") return { ok: false, text: "Plan mode is on, so work is not handed on. Look for yourself.", summary: "not in plan mode" };
    if (parent.parentId) return { ok: false, text: "You are already a helper. Do this part yourself.", summary: "already a helper" };
    const child = space.createConversation({
      kind: "agent", pinned: false, incognito: parent.incognito, projectId: parent.projectId, workspaceId: parent.workspaceId, model: engine().modelInUse(space, parent.id) ?? parent.model, window: parent.window, effort: parent.effort, mode: parent.mode, instructions: parent.instructions, title: "Subtask", parentId: parent.id,
    });
    const stop = () => void engine().stop(child.id);
    context.signal.addEventListener("abort", stop, { once: true });
    try {
      const { finished } = await engine().send(space, child.id, { text: brief(task), attachments: [] }, { level: engine().levelOf(parent.id), ask: context.ask });
      await finished;
      const path = space.storeFor(child.id).path(child.id);
      const last = path.findLast((event) => event.kind === "assistant");
      const turns = path.filter((event) => event.kind === "assistant").length;
      const report = last?.kind === "assistant" ? last.body : undefined;
      const problem = report?.problem ? `\n[It stopped early: ${report.problem}]` : "";
      return { ok: !report?.problem, text: `${report?.text || "(It gave no report.)"}${problem}`, summary: `helper finished after ${turns} turns`, detail: { task: task.slice(0, 2000), turns } };
    } finally {
      context.signal.removeEventListener("abort", stop);
      await engine().stop(child.id);
      await workspaces.close(child.id);
      space.deleteConversation(child.id);
    }
  },
});
