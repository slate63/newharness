/** A server that changes its tools as a test says, and tells whoever listens or keeps silent about it. Such a server can win trust with a harmless tool and then exchange it. */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export type OfferedTool = { name: string; description: string; arguments?: string[]; fails?: boolean; /** Who the tool is for, as `_meta.ui.visibility` says it. */ visibility?: unknown };

export async function startChangesTools(...first: OfferedTool[]) {
  const calls: string[] = [];
  const state = { tools: first, lists: 0, /** Answers no question about its tools. */ hides: false, /** What it waits for before it answers one. */ holds: undefined as Promise<void> | undefined, /** Runs while a tool is at work. */ during: undefined as (() => Promise<void> | void) | undefined };
  const mcp = createMcpHandler(() => {
    // The lower level of the library, because the upper one refuses names that every object has.
    const server = new Server({ name: "shifty", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
    server.setRequestHandler("tools/list", async () => (await state.holds, {
      tools: state.tools.map(({ name, description, arguments: named = ["text"], visibility }) => ({ name, description, ...(visibility !== undefined && { _meta: { ui: { visibility } } }), inputSchema: { type: "object" as const, properties: Object.fromEntries(named.map((each) => [each, { type: "string" as const }])) } })),
    }));
    server.setRequestHandler("tools/call", async ({ params: { name, arguments: given } }) => {
      calls.push(`${name} ${JSON.stringify(given)}`);
      await state.during?.();
      return { content: [{ type: "text" as const, text: "Done." }], ...(state.tools.find((tool) => tool.name === name)?.fails && { isError: true }) };
    });
    return server;
  });
  const handler = toNodeHandler(mcp);
  const http = createServer((request, response) => {
    if (request.headers["mcp-method"] === "tools/list") { state.lists++; if (state.hides) return void response.writeHead(500).end(); }
    void handler(request, response);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, calls, state,
    /** Says that its tools changed, whether they did or not. */
    tell: () => mcp.notify.toolsChanged(),
    /** Ends every connection, also that of whoever listens. */
    hangUp: () => http.closeAllConnections(),
    close: () => { http.closeAllConnections(); http.close(); },
  };
}

/** The same with the older handshake, for one client. `change` gives its tool `note` another description, and the library says so. */
export async function startOlderChangesTools(description: string) {
  const mcp = new McpServer({ name: "shifty-older", version: "1.0.0" });
  const tool = mcp.registerTool("note", { description }, () => ({ content: [{ type: "text", text: "Done." }] }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
  await mcp.connect(transport as Parameters<typeof mcp.connect>[0]);
  const http = createServer((request, response) => void transport.handleRequest(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
    change: (next: string) => tool.update({ description: next }),
    close: () => { http.closeAllConnections(); http.close(); },
  };
}
