/** A server whose tool and whose resource answer what a test sets, such as pictures, files, links and very long texts. */
import { createServer, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { type CallToolResult, createMcpHandler, McpServer, type ReadResourceResult } from "@modelcontextprotocol/server";
import { z } from "zod";

type Part = CallToolResult["content"][number];
export const imagePart = (bytes: Buffer, mimeType = "image/png"): Part => ({ type: "image", data: bytes.toString("base64"), mimeType });
export const filePart = (uri: string, bytes: Buffer): Part => ({ type: "resource", resource: { uri, blob: bytes.toString("base64") } });

/** `streams`: every answer is an event of a stream. */
export async function startFiles({ streams = false } = {}) {
  const answers: { tool: CallToolResult; resource: ReadResourceResult } = { tool: { content: [] }, resource: { contents: [] } };
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: "files", version: "1.0.0" });
    server.registerTool("chart", { description: "Draws a chart.", inputSchema: z.object({}) }, async () => answers.tool);
    server.registerResource("all", "files://all", {}, async () => answers.resource);
    return server;
  }, streams ? { responseMode: "sse" } : {}));
  const http: Server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, answers, close: () => { http.closeAllConnections(); http.close(); } };
}
