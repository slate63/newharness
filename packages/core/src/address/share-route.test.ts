import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shareRoute } from "./share-route.ts";

const signedIn = vi.fn();
let server: Server, reads: number;
beforeEach(async () => {
  reads = 0;
  server = createServer((asked, answer) => {
    asked.on("data", () => { reads++; });
    asked.pause();
    void shareRoute(asked, answer, new URL(asked.url ?? "/", "http://localhost"), signedIn).then((taken) => { if (!taken) answer.writeHead(404).end(); });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(() => { server.closeAllConnections(); server.close(); vi.clearAllMocks(); });

const ask = (method: string, path: string, body = "") => new Promise<{ status: number | undefined; to: string | undefined }>((resolve, reject) => {
  const asked = request({ port: (server.address() as AddressInfo).port, method, path }, (answer) => { answer.resume(); resolve({ status: answer.statusCode, to: answer.headers.location }); });
  asked.on("error", reject);
  asked.end(body);
});

it("sends whoever shares something to a new chat, and does not ask who it is", async () => {
  expect(await ask("POST", "/share", "text=marmalade")).toEqual({ status: 303, to: "/#/new" });
  expect(await ask("POST", "/share?to=https://x.example/", "")).toEqual({ status: 303, to: "/#/new" });
  expect(signedIn).not.toHaveBeenCalled();
});

it("answers before the body has come", async () => {
  const asked = request({ port: (server.address() as AddressInfo).port, method: "POST", path: "/share", headers: { "content-length": 100_000_000 } });
  asked.on("error", () => undefined);
  const status = new Promise((resolve) => { asked.on("response", (answer) => resolve(answer.statusCode)); });
  asked.flushHeaders();
  expect(await status).toBe(303);
  expect(reads).toBe(0);
  asked.destroy();
});

it("leaves every other request alone", async () => {
  for (const [method, path] of [["GET", "/share"], ["HEAD", "/share"], ["PUT", "/share"], ["POST", "/share/"], ["POST", "/shared"], ["POST", "/api/share"]] as const) expect((await ask(method, path)).status, `${method} ${path}`).toBe(404);
});
