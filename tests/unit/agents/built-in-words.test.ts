import { afterEach, describe, expect, it } from "vitest";
import type { ModelRef } from "../../../packages/protocol/src/index.ts";
import { baseInstructions } from "../../../packages/core/src/conversation/instructions.ts";
import { learnRatio, tokensFor } from "../../../packages/core/src/conversation/tokens.ts";
import type { CommandEngine } from "../../../packages/core/src/workspace/engines/engine.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import { onBuiltInShell } from "../../fixtures/built-in-shell.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";
import { startLeaving, stepsOf } from "../../fixtures/leaving.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

// The same fixed ratio as the test of what all the tools take together.
learnRatio("built-in-words", 1_000_000, 252_000);
const size = (value: unknown) => tokensFor((typeof value === "string" ? value : JSON.stringify(value)).length, "built-in-words");
const runs = (args: Record<string, unknown>): FakeReply => ({ calls: [{ name: "run", args }] });

const results = ({ space }: Pick<Awaited<ReturnType<typeof startLeaving>>, "space">, id: string) => space.storeFor(id).events(id).filter((event) => event.kind === "tool").map((event) => event.body as { ok: boolean; text: string; detail?: Record<string, unknown> });
async function start() {
  const h = await startLeaving(cleanup);
  const ran = onBuiltInShell({ services: h.services });
  return { ...h, ran };
}
/** What the model is sent with the first message. */
async function firstRequest(h: Awaited<ReturnType<typeof start>>, id: string) {
  const from = h.server.model.requests.length;
  await h.go(id, () => ({ text: "Hi." }));
  const request = h.server.model.requests[from];
  return { system: String(request?.messages[0]?.content ?? ""), run: request?.tools?.find((tool) => tool.function.name === "run") };
}

describe("what the model is told where commands run in the built-in shell", () => {
  it("is what works there, and only the two arguments that do", async () => {
    const h = await start();
    const chat = await firstRequest(h, (await h.ada.call("conversations.create", { kind: "chat" })).id);
    const agent = await firstRequest(h, await h.agent());
    for (const { run } of [chat, agent]) {
      expect(run?.function.description).toContain("git (status, diff, log, show, add, commit, branch, switch, restore)"); expect(run?.function.description).toContain("No npm, node, compiler, server, network or installing.");
      expect(Object.keys((run as unknown as { function: { parameters: { properties: object } } }).function.parameters.properties)).toEqual(["command", "reason"]);
      expect(size(run)).toBeLessThanOrEqual(185);
    }
    expect(chat.run?.function.description).toMatch(/Name them in your reply\.$/);
    expect(agent.run?.function.description).toMatch(/Save charts as files\.$/);
    expect(agent.system).toContain("Programs such as npm and compilers do not run here: say what you could not check.");
    expect(agent.system).not.toContain("the project's tests or the program itself");
  });
  it.each(["none", "pages", "search"] as const)("changes one sentence of agent work and nothing on the web: %s", (web) => {
    const [there, here] = (["sandbox", "built-in"] as const).map((engine) => baseInstructions("agent", undefined, web, engine).split("\n")) as [string[], string[]];
    expect(here.filter((line) => !there.includes(line))).toHaveLength(1);
    expect(here).toHaveLength(there.length);
    expect(size(here.join("\n"))).toBeLessThanOrEqual(600);
    expect(baseInstructions("chat", undefined, web, "built-in")).toBe(baseInstructions("chat", undefined, web));
  });
});

describe("a command in the built-in shell", () => {
  it("is asked for once in a chat, in words that name the place, and its step says where it ran", async () => {
    const h = await start();
    const { id } = await h.ada.call("conversations.create", { kind: "chat" });
    const cards = await h.go(id, (request) => (stepsOf(request) < 2 ? runs({ command: `echo ${stepsOf(request)}` }) : { text: "Done." }));
    expect(cards.map((card) => card.reason)).toEqual(["Commands run in this chat's private folder, in the built-in shell, without network access."]);
    expect(h.ran).toEqual(["echo 0", "echo 1"]);
    expect(results(h, id).map((result) => result.detail?.["engine"])).toEqual(["built-in", "built-in"]);
  });
  it("is not started in the background, and the model is told what to do instead", async () => {
    const h = await startLeaving(cleanup);
    // It began where the sandbox worked, so its definition has both arguments.
    const status = () => ({ engine: "sandbox", reason: "", background: true, network: true, device: null }) as const;
    enginesOf(h.services).set("sandbox", { status, open: () => ({ status, longestMs: 1000, background: () => [], close: async () => {} }) as unknown as CommandEngine });
    const id = await h.agent();
    await h.go(id, () => ({ text: "Hi." }));
    const ran = onBuiltInShell(h);
    const tries = [{ command: "python3 -m http.server", background: true }, { handle: "bg1" }];
    await h.go(id, (request) => { const args = tries[stepsOf(request)]; return args ? runs(args) : { text: "Done." }; });
    expect(results(h, id)).toMatchObject(tries.map(() => ({ ok: false, text: "Background commands do not run here. Run it without background; it may take 300 seconds." })));
    expect(ran).toEqual([]);
  });
  it("is refused in one sentence once the administrator has switched the shell off", async () => {
    const h = await start();
    const id = await h.agent();
    await h.go(id, () => ({ text: "Hi." }));
    await h.ada.confirmed("server.updateSettings", { builtInEngine: false });
    await h.go(id, (request) => (stepsOf(request) ? { text: "Done." } : runs({ command: "ls" })));
    expect(results(h, id)).toMatchObject([{ ok: false, text: "This is switched off now." }]);
    expect(h.ran).toEqual([]);
    expect((await h.ada.call("server.info", {})).commands?.engine).toBe("none");
  });
  it("is written as plain text by a model without tool calls, which finishes its task that way", async () => {
    const h = await start();
    const id = await h.agent();
    h.services.connections.updateModel(h.space.id, h.space.conversation(id).model as ModelRef, { tools: false });
    await h.go(id, (request) => (String(request.messages.at(-1)?.content).includes("<output>") ? { text: "There are 3 rows." } : { text: "I will count.\n\n```sh\nwc -l table.csv\n```" }));
    expect(h.ran).toEqual(["wc -l table.csv"]);
  });
});
