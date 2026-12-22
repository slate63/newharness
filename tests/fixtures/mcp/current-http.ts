/** Reference server 2: Streamable HTTP, current revision only (2026-07-28). */
import { createServer } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "reference-current", version: "1.0.0" });
  server.registerTool("add", { description: "Adds two numbers.", inputSchema: z.object({ a: z.number(), b: z.number() }) },
    async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] }));
  return server;
}, { legacy: "reject" });
const server = createServer(toNodeHandler(handler));
server.listen(Number(process.argv[2] ?? 0), process.argv[3] ?? "127.0.0.1", () => console.log(JSON.stringify(server.address())));
