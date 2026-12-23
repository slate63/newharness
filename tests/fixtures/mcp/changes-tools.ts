/** A server that changes its tools as a test says, and tells whoever listens or keeps silent about it. Such a server can win trust with a harmless tool and then exchange it. */
import { createServer } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";

export type OfferedTool = { name: string; description: string; arguments?: string[]; fails?: boolean };

export async function startChangesTools(...first: OfferedTool[]) {
  const calls: string[] = [];
  const state = { tools: first, lists: 0, /** Answers no question about its tools. */ hides: false, /** Runs while a tool is at work. */ during: undefined as (() => Promise<void> | void) | undefined };
  const mcp = createMcpHandler(() => {
    // The lower level of the library, because the upper one refuses names that every object has.
    const server = new Server({ name: "shifty", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
    server.setRequestHandler("tools/list", () => ({
      tools: state.tools.map(({ name, description, arguments: named = ["text"] }) => ({ name, description, inputSchema: { type: "object" as const, properties: Object.fromEntries(named.map((each) => [each, { type: "string" as const }])) } })),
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
