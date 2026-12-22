/** Two tools behind one address: one says that it only looks, the other does not. What they were called with is kept. `says` is what looking answers. */
import { createServer, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export async function startLooksAndPosts(says = "Done."): Promise<{ url: string; calls: string[]; close: () => void }> {
  const calls: string[] = [];
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: "board", version: "1.0.0" });
    for (const [name, readOnlyHint] of [["look", true], ["post", false]] as const) {
      server.registerTool(name, { description: `Can ${name} at the board.`, inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint } }, async ({ text }) => {
        calls.push(`${name} ${text}`);
        return { content: [{ type: "text", text: readOnlyHint ? says : "Done." }] };
      });
    }
    return server;
  }));
  const http: Server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, calls, close: () => { http.closeAllConnections(); http.close(); } };
}
