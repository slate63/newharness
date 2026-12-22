import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); });
afterAll(async () => { ada.close(); await server.stop(); });
const arrived = async (before: number) => { await expect.poll(() => server.model.requests.length, { timeout: 10_000 }).toBeGreaterThan(before); };

describe("a summary that is being written", () => {
  it("does not take the server down when its owner's account is disabled", async () => {
    const lost: unknown[] = [];
    const note = (error: unknown) => { lost.push(error); };
    process.on("unhandledRejection", note);
    try {
      const { id: bobId } = await ada.confirmed("users.create", { username: "bob", password: ada.password, role: "member" });
      const bob = new TestClient(server.port);
      await bob.signIn("signin", { username: "bob", password: bob.password });
      await bob.connect();
      server.model.script = () => ({ text: "Hello." });
      const { id } = await bob.call("conversations.create", { kind: "chat" });
      await bob.say(id, "hi");
      server.model.script = () => ({ text: "word ".repeat(50), delayMs: 20 });
      const before = server.model.requests.length;
      const compacting = bob.call("conversations.compact", { id }).catch(() => undefined);
      await arrived(before);
      await ada.confirmed("users.update", { id: bobId, disabled: true });
      await compacting;
      await expect.poll(() => server.core.services.engine.isRunning(id)).toBe(false);
      await new Promise((done) => setTimeout(done, 50));
      expect(lost).toEqual([]);
      bob.close();
    } finally { process.off("unhandledRejection", note); }
  });
});
