/** A small stand-in for the built-in MCP server: three of its tools under the same names, with a project as the only thing left to do. */
import { createServer } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const projects: string[] = [];
const text = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "NewHarness", version: "1.0.0" });
  server.registerTool("setup_status", { description: "Says what is set up and what is still to do.", inputSchema: z.object({}) }, async () => ({ content: [{ type: "text", text: [
    "Everything that is needed is set up.",
    "- Connect a model and test it: done. Screen: #/settings/models",
    "- Invite other people: only the administrator can do this. Screen: #/settings/users",
    `- Make a project: ${projects.length > 0 ? "done" : "optional, not done. Tool: create_project"}`,
  ].join("\n") }] }));
  server.registerTool("create_project", { description: "Creates a project.", inputSchema: z.object({ name: z.string() }) }, async ({ name }) => { projects.push(name); return text(`Made. It is called ${name}.`); });
  server.registerTool("guide", { description: "Explains a topic, such as backup.", inputSchema: z.object({ topic: z.string() }) }, async ({ topic }) => text({ topic, text: "Copy the volumes." }));
  return server;
}, { legacy: "reject" });
const server = createServer(toNodeHandler(handler));
server.listen(0, "127.0.0.1", () => console.log(JSON.stringify(server.address())));
