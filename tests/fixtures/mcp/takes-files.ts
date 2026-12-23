/** Tools that want the content of a file, each in another form. What they were called with is kept. */
import { createServer, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const shapes = {
  upload_file: z.object({ name: z.string(), content: z.string().describe("The file content, encoded as base64") }),
  add_picture: z.object({ title: z.string(), picture: z.string().meta({ format: "uri" }) }),
  save_document: z.object({ folder: z.string(), document: z.object({ name: z.string(), mediaType: z.string(), data: z.string() }).meta({ "x-nh-file": true }) }),
  strict_upload: z.object({ content: z.base64() }),
  short_upload: z.object({ content: z.string().max(10) }),
  open_file: z.object({ source: z.object({ file: z.string() }) }),
};
export type FileTool = keyof typeof shapes;
export const fileTools = Object.keys(shapes) as FileTool[];

export async function startTakesFiles(): Promise<{ url: string; calls: { tool: string; args: Record<string, unknown> }[]; close: () => void }> {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: "drive", version: "1.0.0" });
    for (const tool of fileTools) server.registerTool(tool, { description: "Stores something.", inputSchema: shapes[tool] as z.ZodType<Record<string, unknown>> }, async (args) => { calls.push({ tool, args }); return { content: [{ type: "text", text: "Stored." }] }; });
    return server;
  }, { maxRequestBodySize: 100_000_000 }), { maxRequestBodySize: 100_000_000 });
  const http: Server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, calls, close: () => { http.closeAllConnections(); http.close(); } };
}
