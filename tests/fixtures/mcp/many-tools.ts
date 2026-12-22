/** 100 tools behind one address, and 20 requests that each one tool answers. */
import { createServer, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const services: Record<string, string> = {
  issue: "bug tracker issue", invoice: "invoice", contact: "address book contact", event: "calendar event", document: "shared document", ticket: "customer support ticket", order: "shop order", product: "product in the catalogue",
  employee: "employee record", server: "cloud server", deployment: "software deployment", campaign: "marketing campaign", survey: "survey", room: "meeting room booking", shipment: "parcel shipment", payment: "payment", task: "to-do task", note: "note", playlist: "music playlist", recipe: "recipe",
};
const actions: Record<string, [string, z.ZodRawShape]> = {
  create: ["Creates a new", { title: z.string().describe("Title or name") }], get: ["Gets the details of one", { id: z.string().describe("Identifier") }], list: ["Lists every", { limit: z.number().int().optional() }],
  update: ["Changes the title of a", { id: z.string(), title: z.string() }], delete: ["Deletes a", { id: z.string() }],
};
export const requests: { ask: string; tool: string }[] = [
  { ask: "Open a bug called Login loops forever.", tool: "create_issue" }, { ask: "What are the details of parcel S-88?", tool: "get_shipment" }, { ask: "Show me all our cloud servers.", tool: "list_server" }, { ask: "Rename playlist P1 to Morning run.", tool: "update_playlist" },
  { ask: "Get rid of support ticket T-12.", tool: "delete_ticket" }, { ask: "Add Priya Nair to my address book.", tool: "create_contact" }, { ask: "Look up order O-551 for me.", tool: "get_order" }, { ask: "Which surveys do we have?", tool: "list_survey" },
  { ask: "Change the title of calendar event E7 to Dentist.", tool: "update_event" }, { ask: "Remove recipe R3.", tool: "delete_recipe" }, { ask: "Start a marketing campaign named Spring sale.", tool: "create_campaign" }, { ask: "Pull up employee record 204.", tool: "get_employee" },
  { ask: "List my to-do tasks.", tool: "list_task" }, { ask: "Rename shared document D9 to Final plan.", tool: "update_document" }, { ask: "Cancel meeting room booking M4 by deleting it.", tool: "delete_room" }, { ask: "Create an invoice titled March retainer.", tool: "create_invoice" },
  { ask: "What do we know about payment PAY-3?", tool: "get_payment" }, { ask: "Show all products in the catalogue.", tool: "list_product" }, { ask: "Retitle note N2 as Ideas.", tool: "update_note" }, { ask: "Delete deployment DEP-6.", tool: "delete_deployment" },
];
export async function startManyTools(): Promise<{ url: string; calls: string[]; close: () => void }> {
  const calls: string[] = [];
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: "office", version: "1.0.0" });
    for (const [action, [verb, shape]] of Object.entries(actions)) {
      for (const [service, words] of Object.entries(services)) {
        const name = `${action}_${service}`;
        server.registerTool(name, { description: `${verb} ${words}.`, inputSchema: z.object(shape) }, async (args: Record<string, unknown>) => { calls.push(name); return { content: [{ type: "text", text: `${name} done: ${JSON.stringify(args)}` }] }; });
      }
    }
    return server;
  }));
  const http: Server = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`, calls, close: () => { http.closeAllConnections(); http.close(); } };
}
