import { mkdtempSync, rmSync } from "node:fs";
import { Agent, createServer, request, type RequestListener, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createIngressServer, type IngressOptions } from "./ingress.ts";

const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0).reverse()) end(); });
const stop = (server: Server) => () => { server.closeAllConnections(); server.close(); };

/** A core that refuses what is sent to /refuse without reading it, and says of everything else how much came. */
const core: RequestListener = async (asked, answer) => {
  if (asked.url === "/refuse") return void answer.writeHead(400, { "content-type": "text/plain" }).end("Too large.");
  let size = 0;
  try { for await (const part of asked) size += (part as Buffer).length; } catch { return; }
  answer.end(`${size} bytes`);
};
async function front(options: Partial<IngressOptions> = {}): Promise<number> {
  const folder = mkdtempSync(join(tmpdir(), "nh-in-"));
  ends.push(() => rmSync(folder, { recursive: true, force: true }));
  const coreSocket = join(folder, "core.sock");
  const inner = createServer(core).listen(coreSocket);
  const outer = createIngressServer({ coreSocket, hosts: ["localhost"], trustedProxies: [], ...options }).listen(0, "127.0.0.1");
  ends.push(stop(inner), stop(outer));
  await Promise.all([inner, outer].map((server) => new Promise((resolve) => server.once("listening", resolve))));
  return (outer.address() as AddressInfo).port;
}
const send = (port: number, path: string, size: number, agent: Agent | false = false): Promise<string> => new Promise((resolve) => {
  const sent = request({ agent, host: "127.0.0.1", port, path, method: "POST", headers: { host: "localhost", "content-length": size } }, async (answer) => {
    let text = "";
    try { for await (const part of answer) text += String(part); } catch (error) { return resolve(`broke off: ${String(error)}`); }
    resolve(`${answer.statusCode} ${text}`);
  });
  sent.on("error", (error) => resolve(`lost: ${String(error)}`));
  sent.end(Buffer.alloc(size));
});

it("a large upload that is refused at once leaves the connection good for what comes next", async () => {
  const port = await front();
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  ends.push(() => agent.destroy());
  for (let round = 0; round < 5; round++) {
    expect(await send(port, "/refuse", 20_000_000, agent)).toBe("400 Too large.");
    expect(await send(port, "/take", 1000, agent)).toBe("200 1000 bytes");
  }
}, 10_000);

it("whoever closes the connection after each request, as many proxies do, still hears why", async () => {
  const port = await front();
  for (let round = 0; round < 10; round++) expect(await send(port, "/refuse", 20_000_000)).toBe("400 Too large.");
  expect(await send(port, "/take", 20_000_000)).toBe("200 20000000 bytes");
}, 10_000);

it("whoever goes on sending after a refusal is cut off after a while", async () => {
  const port = await front({ discardMs: 200 });
  const socket = connect(port, "127.0.0.1");
  ends.push(() => socket.destroy());
  let heard = "";
  socket.on("data", (part) => { heard += String(part); });
  socket.on("error", () => {});
  socket.write("POST /refuse HTTP/1.1\r\nhost: localhost\r\ncontent-length: 1000000000\r\n\r\n");
  const drip = setInterval(() => socket.write("x"), 20);
  ends.push(() => clearInterval(drip));
  const begun = performance.now();
  await new Promise((resolve) => socket.once("close", resolve));
  expect(heard).toContain("400 Bad Request");
  expect(heard).toContain("Too large.");
  expect(performance.now() - begun).toBeLessThan(3000);
});
