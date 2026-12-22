import type { ToolDefinition } from "../../packages/runtime/src/index.ts";
import { FakeModel } from "./fake-model.ts";
import { startTestServer } from "./server.ts";

/** The thirteen definitions exactly as an agent conversation sends them (without `run`'s sandbox, it is added from the source). */
export async function startCoreTools(): Promise<ToolDefinition[]> {
  const model = new FakeModel();
  const server = await startTestServer({ model });
  try {
    const { runTool } = await import("../../packages/core/src/tools/run.ts");
    const { toolDefinition } = await import("../../packages/core/src/tools/tool.ts");
    const client = await server.administrator();
    const workspace = await client.call("workspaces.create", { name: "w", kind: "scratch" });
    const { id } = await client.call("conversations.create", { kind: "agent", workspaceId: workspace.id });
    await client.say(id, "hello");
    client.close();
    const sent = model.requests[0]?.tools ?? [];
    return sent.some((entry) => entry.function.name === "run") ? sent : [sent[0] as ToolDefinition, toolDefinition(runTool(server.core.services.spaces, server.core.services.workspaces)), ...sent.slice(1)];
  } finally { await server.stop(); }
}
