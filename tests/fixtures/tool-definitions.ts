import type { ToolDefinition } from "../../packages/runtime/src/index.ts";
import type { TestClient } from "./client.ts";
import { FakeModel } from "./fake-model.ts";
import { startTestServer } from "./server.ts";

type Sent = { tools: ToolDefinition[]; system: string };
export type SentBeforeTheFirstWord = { chat: Sent; agent: Sent };

/** Turns on whatever can add a tool or make one's definition longer. A feature with a switch of that kind adds it here. */
async function everySwitchOn(client: TestClient): Promise<void> {
  await client.call("settings.update", { memory: { enabled: true, approval: true } });
  await client.confirmed("server.updateSettings", { builtInMcp: true });
  // Nothing is searched for. It only has to be on offer, in every new conversation.
  await client.confirmed("web.saveSettings", { provider: "wikipedia" });
  await client.call("settings.update", { web: { inNewChats: true, askBeforeResearch: true } });
  // As many as one conversation can use. Those that there is no room for are left out of the definition of `delegate`.
  for (let index = 10; index < 30; index++) await client.call("helpers.save", { text: `---\nname: my-helper-${index}\ndescription: Does one part of the work\n---\nDo it.` });
}

/** What the model gets with the first message of a chat and of agent work, from the running server (without `run`'s sandbox, its definition is added from the source). */
export async function startEveryTool(): Promise<SentBeforeTheFirstWord> {
  const model = new FakeModel();
  const server = await startTestServer({ model });
  try {
    const { runTool } = await import("../../packages/core/src/tools/run.ts");
    const { toolDefinition } = await import("../../packages/core/src/tools/tool.ts");
    const client = await server.administrator();
    await everySwitchOn(client);
    const space = server.core.services.spaces.get((await client.call("server.info", {})).user.id);
    const first = async (id: string): Promise<Sent> => {
      const before = model.requests.length;
      await client.say(id, "hello");
      const request = model.requests[before];
      if (!request) throw new Error("The model was not asked.");
      const tools = request.tools ?? [];
      return {
        system: String(request.messages[0]?.content ?? ""),
        tools: tools.some((entry) => entry.function.name === "run") ? tools : [...tools.slice(0, 1), toolDefinition(runTool(server.core.services.spaces, server.core.services.workspaces)({ engine: "sandbox", reason: "", background: true, network: true, device: null }), space.conversation(id)), ...tools.slice(1)],
      };
    };
    const chat = await first((await client.call("conversations.create", { kind: "chat" })).id);
    const workspace = await client.call("workspaces.create", { name: "w", kind: "scratch" });
    const agent = await first((await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id })).id);
    client.close();
    return { chat, agent };
  } finally { await server.stop(); }
}

/** The thirteen definitions exactly as an agent conversation sends them. */
export const startCoreTools = async (): Promise<ToolDefinition[]> => (await startEveryTool()).agent.tools;
