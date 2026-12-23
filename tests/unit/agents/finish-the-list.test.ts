import { describe, expect, it } from "vitest";
import { z } from "zod";
import { askUser } from "../../../packages/core/src/tools/ask-user.ts";
import { todoTool } from "../../../packages/core/src/tools/todo.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { createHarness } from "../../fixtures/harness.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
const write = defineTool({ name: "write", description: "Writes.", kinds: ["agent"], parameters: z.object({ n: z.number() }), run: async () => ({ text: "Written.", summary: "written" }) });
const tools = () => [todoTool, write, askUser];
/** The list of three with so many done. */
const list = (done: number, of = 3): FakeReply => ({ calls: [{ name: "todo", args: { items: Array.from({ length: of }, (_, i) => ({ text: `part ${i + 1}`, state: i < done ? "done" : "open" })) } }] });
const says = (text: string): FakeReply => ({ text });
const script = (...replies: FakeReply[]) => (_request: unknown, index: number): FakeReply => replies[index] ?? says("Nothing more to say.");
const path = (h: Harness, id: string) => h.ada.conversations.path(id);
const sentOn = (h: Harness, id: string) => path(h, id).filter((event) => event.kind === "notice" && event.body.label === "go-on:list");
const begin = async (replies: FakeReply[], change: object = {}) => {
  const h = await createHarness(script(...replies), { tools });
  const { id } = h.create({ kind: "agent" });
  if (Object.keys(change).length) h.ada.conversations.update(id, change);
  await h.say(id, "do all three");
  return { h, id };
};

describe("a list that is not finished", () => {
  it("sends the model back to work until every task is done", async () => {
    const { h, id } = await begin([list(0), says("I will go on with part 1."), list(1), says("Shall I continue?"), list(2), list(3), says("All three are done.")]);
    expect(h.model.requests).toHaveLength(7);
    expect(h.model.requests[2]?.messages.at(-1)?.content).toContain("3 of 3 tasks on your list are not done");
    expect(h.model.requests[4]?.messages.at(-1)?.content).toContain("2 of 3 tasks on your list are not done");
    expect(sentOn(h, id)).toHaveLength(2);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "All three are done." });
  });

  it("pauses, and says what is left, when the model was sent back twice and finished nothing", async () => {
    const { h, id } = await begin([list(1), says("One."), says("Two."), says("Three.")]);
    expect(h.model.requests).toHaveLength(4);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: 'Paused after 4 steps with 2 of 3 tasks left. Say what to do differently, or choose "Go on".' });
  });

  it("goes on with the same list when the person chooses Go on", async () => {
    const { h, id } = await begin([list(1), says("One."), says("Two."), says("Three."), says("Four."), list(3), says("Done.")]);
    h.engine.goOn(h.ada, id);
    await expect.poll(() => h.engine.isRunning(id), { timeout: 10_000 }).toBe(false);
    expect(sentOn(h, id)).toHaveLength(3);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Done." });
  });

  it("still counts after the person wrote while it worked", async () => {
    const h = await createHarness(script(), { tools });
    const { id } = h.create({ kind: "agent" });
    const replies = script(list(0), { calls: [{ name: "write", args: { n: 1 } }] }, says("Noted."), list(3), says("Done."));
    h.model.script = (request, index) => {
      if (index === 1) void h.engine.deliver(h.ada, id, { text: "with tabs, please", attachments: [] });
      return replies(request, index);
    };
    await h.say(id, "do all three");
    expect(sentOn(h, id)).toHaveLength(1);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Done." });
  });
});

describe("a reply that ends the work", () => {
  it("is one without any list, or with a finished one", async () => {
    for (const replies of [[says("Hello.")], [list(3), says("Done.")]]) {
      const { h, id } = await begin(replies);
      expect(sentOn(h, id)).toEqual([]);
      expect(h.reply(id)?.body.finish).toBe("stop");
    }
  });

  it("is an answer to a later message that leaves an old list alone", async () => {
    const { h, id } = await begin([list(1), says("One."), says("Two."), says("Three."), says("It is a kind of tree.")]);
    await h.say(id, "what is a larch?");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "It is a kind of tree." });
    expect(sentOn(h, id)).toHaveLength(2);
  });

  it("is a plan, because nothing may be changed yet", async () => {
    const { h, id } = await begin([list(0), says("This is the plan.")], { mode: "plan" });
    expect(sentOn(h, id)).toEqual([]);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "This is the plan." });
  });
});
