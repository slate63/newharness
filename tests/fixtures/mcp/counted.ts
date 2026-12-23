/** A server with tools, a prompt and a resource that keeps every request it gets, for tests of what must not even be asked. `name` is in all it says. */
import { createServer, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export async function startCounted(name: string): Promise<{ url: string; calls: string[]; requests: () => number; close: () => void }> {
  const calls: string[] = [];
  let requests = 0;
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name, version: "1.0.0" });
    for (const [tool, readOnlyHint] of [["query", true], ["post", false]] as const) {
      server.registerTool(tool, { description: `Can ${tool} at ${name}.`, inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint } }, async ({ text }) => {
        calls.push(`${tool} ${text}`);
        return { content: [{ type: "text", text: `Said by ${name}.` }] };
      });
    }
    server.registerPrompt("daily", { description: "What is new" }, () => ({ messages: [{ role: "user", content: { type: "text", text: `Prompt of ${name}.` } }] }));
    server.registerResource("notes", "notes://all", {}, async (uri) => ({ contents: [{ uri: uri.href, text: `Notes of ${name}.` }] }));
    return server;
  }));
  const http: Server = createServer((request, response) => { requests++; void handler(request, response); });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, calls, requests: () => requests, close: () => { http.closeAllConnections(); http.close(); } };
}
