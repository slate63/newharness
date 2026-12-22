/** Reference server 3: Streamable HTTP with the older handshake, on the previous major version of the library. */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const sessions = new Map<string, StreamableHTTPServerTransport>();
async function readBody(request: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : undefined;
}
const server = createServer((request, response) => {
  void (async () => {
    const body = await readBody(request);
    let transport = sessions.get(String(request.headers["mcp-session-id"] ?? ""));
    if (!transport) {
      const created = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (id) => { sessions.set(id, created); } });
      transport = created;
      const mcp = new McpServer({ name: "reference-older", version: "1.0.0" });
      mcp.registerTool("echo", { description: "Repeats text.", inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }));
      await mcp.connect(created as Parameters<typeof mcp.connect>[0]);
    }
    await transport.handleRequest(request, response, body);
  })().catch(() => { if (!response.headersSent) response.writeHead(500).end(); });
});
server.listen(Number(process.argv[2] ?? 0), process.argv[3] ?? "127.0.0.1", () => console.log(JSON.stringify(server.address())));
