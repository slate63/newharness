import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => { vi.useRealTimers(); return server.stop(); });

it("the test client waits for a reply also when a test moves the date on by a day meanwhile", async () => {
  server.model.script = () => ({ text: "Late, but here.", delayMs: 700 });
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  vi.useFakeTimers({ toFake: ["Date"] });
  await ada.call("conversations.send", { id, text: "hello" });
  const settled = ada.settled(id);
  await new Promise((resolve) => setTimeout(resolve, 100));
  vi.setSystemTime(Date.now() + 25 * 3_600_000);
  const view = await settled;
  expect(view.events.at(-1)).toMatchObject({ kind: "assistant", body: { text: "Late, but here." } });
});
