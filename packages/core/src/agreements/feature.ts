import type { FeatureModule } from "../feature.ts";
import { mayUse } from "../helpers/kinds.ts";
import type { Handlers } from "../server/services.ts";
import { serviceLines } from "../tools/call-tool.ts";
import { addServer, checkOfSources, declineServer, workspaceServers } from "./workspace-servers.ts";

const handlers: Handlers = {
  "workspaces.servers": { run: ({ id }, { space }, s) => workspaceServers(s, space, id) },
  "workspaces.addServer": { sensitive: true, run: (shown, { space }, s) => addServer(s, space, shown) },
  "workspaces.declineServer": { run: (shown, { space }, s) => { declineServer(s, space, shown); return {}; } },
};
const intro = `# MCP servers of this workspace

This workspace's file .mcp.json names these, and the user agreed to them. Search with find, kind tools, to get a tool's arguments, then use call_tool with its full name.`;

export const agreementsFeature: FeatureModule = {
  name: "agreements",
  create: (services) => {
    const { connectors } = services;
    connectors.sourceProblem = checkOfSources(services);
    return {
      handlers,
      hooks: {
        prefixParts: async (space, conversation) => {
          if (!conversation.workspaceId || !mayUse(conversation, "call_tool")) return [];
          const tools = (await connectors.tools(space.id, conversation.workspaceId)).filter((found) => found.ofWorkspace);
          return tools.length ? [{ name: "MCP servers of this workspace", text: `${intro}\n\n${serviceLines(tools).join("\n")}` }] : [];
        },
      },
    };
  },
};
