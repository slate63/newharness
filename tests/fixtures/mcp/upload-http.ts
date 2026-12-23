/** A service whose tools take no file: one tool names an address, the file is sent there, and the tool gets a reference to it. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type RequestListener } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export type Arrived = { method: string; path: string; headers: IncomingHttpHeaders; body: Buffer };

/** A certificate for this computer, made anew each time, so that no key lies in the repository. */
function certificate(): { key: string; cert: string } {
  const folder = mkdtempSync(join(tmpdir(), "nh-certificate-"));
  try {
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

export async function startUploads() {
  const { key, cert } = certificate();
  const arrived: Arrived[] = [];
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  /** What the service does next. `address` is where it wants the file, when that is not its own place for files. */
  const state: { address: string | undefined; status: number; refuses: string | undefined; meanwhile: () => unknown } = { address: undefined, status: 200, refuses: undefined, meanwhile: () => {} };
  const take: RequestListener = (request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part)).on("end", () => {
      arrived.push({ method: request.method ?? "", path: request.url ?? "", headers: request.headers, body: Buffer.concat(parts) });
      response.writeHead(state.status, state.status === 307 ? { location: `${files}/elsewhere` } : {}).end("what the place for files answers");
    });
  };
  const listen = async (server: ReturnType<typeof createServer> | ReturnType<typeof createSecureServer>) => { await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)); return `127.0.0.1:${(server.address() as AddressInfo).port}`; };
  const secure = createSecureServer({ key, cert }, take), plain = createServer(take);
  const files = `https://${(await listen(secure)).replace("127.0.0.1", "localhost")}`, unencrypted = `http://${await listen(plain)}`;
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: "drawings", version: "1.0.0" });
    server.registerTool("create_upload", { description: "Names an address for a file.", inputSchema: z.object({ filename: z.string(), size: z.number(), type: z.string().optional() }), outputSchema: z.object({ upload: z.object({ url: z.string(), id: z.string() }) }) }, async (args) => {
      calls.push({ tool: "create_upload", args });
      await state.meanwhile();
      if (state.refuses !== undefined) return { isError: true, content: [{ type: "text", text: state.refuses }] };
      const upload = { url: state.address ?? `${files}/put/7?signature=very-secret`, id: "asset-7" };
      return { content: [{ type: "text", text: JSON.stringify({ upload }) }], structuredContent: { upload } };
    });
    server.registerTool("finish_upload", { description: "Closes an upload.", inputSchema: z.object({ id: z.string() }) }, async (args) => { calls.push({ tool: "finish_upload", args }); return { content: [{ type: "text", text: "Closed." }] }; });
    server.registerTool("place_picture", { description: "Puts a picture into a drawing.", inputSchema: z.object({ drawing: z.string(), asset: z.string().regex(/^asset-\d+$/).describe("The id of an uploaded picture") }) }, async (args) => { calls.push({ tool: "place_picture", args }); return { content: [{ type: "text", text: "Placed." }] }; });
    return server;
  }));
  const mcp = createServer((request, response) => void handler(request, response));
  const url = `http://${await listen(mcp)}/mcp`;
  const all = [mcp, secure, plain];
  return { url, files, unencrypted, cert, arrived, calls, state, close: () => { for (const server of all) { server.closeAllConnections(); server.close(); } } };
}
