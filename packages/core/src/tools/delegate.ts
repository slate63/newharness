import { z } from "zod";
import type { Engine } from "../conversation/engine.ts";
import { decide } from "../permissions/permissions.ts";
import { helperKinds, helperNames } from "../helpers/kinds.ts";
import { filesProblem } from "../helpers/scope.ts";
import type { UserSpaces } from "../users/space.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { defineTool } from "./tool.ts";

export const delegateTool = (spaces: UserSpaces, workspaces: Workspaces, engine: () => Engine) => defineTool({
  name: "delegate",
  description: "Give a self-contained subtask to a helper with a fresh memory, such as searching widely or a separate change. Say everything it needs to know. You get back only its report. helper: scout finds and reads, builder makes one change, checker runs checks, reviewer looks for mistakes, joiner fits finished pieces together. files: what a builder or joiner may change.",
  kinds: ["agent"],
  parameters: z.object({
    task: z.string().min(1).max(20_000), helper: z.enum(helperNames).optional().describe("builder when left out"), files: z.array(z.string()).optional().describe("Paths or patterns, like src/app.ts or src/pages/**"),
  }),
  run: async ({ task, helper = "builder", files }, context) => {
    const space = spaces.get(context.userId);
    const parent = space.conversation(context.conversation.id);
    if (decide({ kind: "delegate" }, parent.mode) === "block") return { ok: false, text: "Plan mode is on, so work is not handed on. Look for yourself.", summary: "not in plan mode" };
    if (parent.parentId) return { ok: false, text: "You are already a helper. Do this part yourself.", summary: "already a helper" };
    const problem = files && (helperKinds[helper].writes ? filesProblem(files) : `A ${helper} changes nothing, so leave files out.`);
    if (problem) return { ok: false, text: problem, summary: "files cannot be used" };
    const child = space.createConversation({
      kind: "agent", pinned: false, incognito: parent.incognito, projectId: parent.projectId, workspaceId: parent.workspaceId, model: engine().modelInUse(space, parent.id) ?? parent.model, window: parent.window, effort: parent.effort, mode: parent.mode, instructions: parent.instructions, title: "Subtask", parentId: parent.id,
      helper: { kind: helper, files: files ?? null, taskId: "task" },
    });
    const stop = () => void engine().stop(child.id);
    context.signal.addEventListener("abort", stop, { once: true });
    try {
      const { finished } = await engine().send(space, child.id, { text: task, attachments: [] }, { level: engine().levelOf(parent.id), ask: context.ask });
      await finished;
      const path = space.storeFor(child.id).path(child.id);
      const last = path.findLast((event) => event.kind === "assistant");
      const turns = path.filter((event) => event.kind === "assistant").length;
      const report = last?.kind === "assistant" ? last.body : undefined;
      const early = report?.problem ? `\n[It stopped early: ${report.problem}]` : "";
      return { ok: !report?.problem, text: `${report?.text || "(It gave no report.)"}${early}`, summary: `${helper} finished after ${turns} turns`, detail: { task: task.slice(0, 2000), turns, helper, ...(files ? { files: files.map((file) => file.slice(0, 200)) } : {}) } };
    } finally {
      context.signal.removeEventListener("abort", stop);
      await engine().stop(child.id);
      await workspaces.close(child.id);
      space.deleteConversation(child.id);
    }
  },
});
