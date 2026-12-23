import { expect, it } from "vitest";
import { z } from "zod";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import { createHarness } from "../../fixtures/harness.ts";

it("what a skill did to the workspace counts as the conversation's own work, as with commands and helpers", async () => {
  const tool = (name: string) => defineTool({ name, description: name, kinds: ["chat", "agent"], parameters: z.object({}), run: async () => ({ text: "done", summary: name }) });
  for (const [name, expected] of [["activate_skill", true], ["delegate", true], ["run", true], ["read", false]] as const) {
    const own: boolean[] = [];
    const h = await createHarness((request) => (request.messages.some((message) => message.role === "tool") ? { text: "Done." } : { calls: [{ name, args: {} }] }), {
      tools: () => [tool(name)], atTurn: async (_space, _conversation, mine) => { own.push(mine); },
    });
    const { id } = h.create({ mode: "auto-run" });
    await h.say(id, "go");
    expect(own, name).toEqual([false, expected]);
  }
});
