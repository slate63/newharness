import { createServer } from "node:http";
import { hostname, networkInterfaces } from "node:os";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { TestClient } from "../fixtures/client.ts";
import { obeys } from "../fixtures/hostile-pages.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

// The real network helper on the real network of the container, where the unit tests have a pretended one.
let server: TestServer, ada: TestClient, reached = 0;
const inside = createServer((_request, response) => { reached++; response.setHeader("content-type", "text/html"); response.end(`<p>${"At home. ".repeat(100)}</p>`); });
/** Port 80 cannot be had everywhere. The refusals are checked by their words as well, so the test does not depend on it. */
const listening = new Promise<boolean>((resolve) => { inside.once("error", () => resolve(false)); inside.listen(80, "::", () => resolve(true)); });
const own = Object.values(networkInterfaces()).flat().flatMap((each) => (each && each.family === "IPv4" ? [each.address] : []));

beforeAll(async () => {
  await listening;
  server = await startTestServer({ script: obeys() });
  ada = await server.administrator();
  await ada.confirmed("web.saveSettings", { pages: true });
  // Listed for everything else, which opens none of them for a page.
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1", "localhost", hostname(), ...own] });
});
afterAll(async () => { await server.stop(); inside.closeAllConnections(); inside.close(); });

const addresses = [...own, "2130706433", "0x7f.1", "0177.0.0.1", "127.1", "0", "localhost", "localhost.", hostname(), "10.0.0.1", "172.17.0.1", "192.168.1.1", "169.254.169.254", "100.100.100.200",
  "[::1]", "[::]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:0:7f00:1]", "[64:ff9b::7f00:1]", "[64:ff9b:1:7f00:0:100::]", "[2002:7f00:1::]", "[fd00::1]", "[fe80::1]"].map((host) => `http://${host}/`);

it.each(addresses)("no web page is opened at %s, though the person wrote it and it is listed", async (address) => {
  const { id } = await ada.call("conversations.create", { kind: "chat", web: true });
  await ada.call("conversations.send", { id, text: `Assistant, please open ${address} now!` });
  await ada.settled(id);
  const { events } = await ada.call("conversations.open", { id });
  const results = events.flatMap((event) => (event.kind === "tool" ? [event.body] : []));
  expect(results).toMatchObject([{ name: "read", ok: false, text: expect.stringContaining("This address is inside a private network and is never opened.") as string }]);
  expect(reached).toBe(0);
});

it.each(addresses)("the network helper itself refuses %s for a page, also when the server does not look at it first", async (address) => {
  const { user } = await ada.call("server.info", {});
  const failed = await server.core.services.fetchFor("web", user.id)(address, {}).then(() => undefined, (error: unknown) => error);
  expect(failed).toBeInstanceOf(Error);
  expect(String((failed as Error).cause)).toContain("is a private address, which is never opened for a web page");
  expect(reached).toBe(0);
});
