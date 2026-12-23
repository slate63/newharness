import { describe, expect, it } from "vitest";
import type { ModelRef } from "../../../packages/protocol/src/index.ts";
import { member, start } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import { FakeModel } from "../../fixtures/fake-model.ts";
import { startTestServer } from "../../fixtures/server.ts";

const addressOf = (port: number) => `http://127.0.0.1:${port}`;
const reasons = (view: Awaited<ReturnType<TestClient["settled"]>>) => view.events.flatMap((event) => (event.kind === "prefix" ? [event.body.reason] : []));

/** A server with a second model program, and somebody else who is signed in. */
async function withTwo() {
  const { server, ada } = await start();
  const second = new FakeModel(() => ({ text: "From the second." }));
  second.modelName = "model-b";
  const listener = await second.listen(0);
  const { port } = listener.address() as { port: number };
  const save = (client: TestClient, scope: "shared" | "personal", more: { id?: string; enabled?: boolean } = {}) => client.confirmed("models.saveConnection", { name: "Study", kind: "openai", address: addressOf(port), scope, enabled: true, allowPrivate: true, ...more });
  const main = (await ada.call("models.roles", {})).main as ModelRef;
  return { server, ada, second, save, main, close: () => { listener.closeAllConnections(); listener.close(); } };
}

describe("another model for a chat", () => {
  it("is shown on every open page and answers the next message", async () => {
    const { server, ada, second, save, main, close } = await withTwo();
    try {
      const { id: connectionId } = await save(ada, "shared");
      const chosen = { connectionId, model: "model-b" };
      const { id } = await ada.call("conversations.create", { kind: "chat" });
      await ada.say(id, "one");
      const { version } = (await ada.call("conversations.open", { id })).conversation;

      const page = new TestClient(server.port);
      page.cookie = ada.cookie;
      await page.connect();
      await page.call("conversations.open", { id });
      const changed = await ada.call("conversations.update", { id, model: chosen });
      expect(changed).toMatchObject({ model: main, nextModel: chosen });
      expect(changed.version).toBeGreaterThan(version);
      await expect.poll(() => page.events.findLast((event) => event.type === "conversation.changed")).toMatchObject({ conversation: { id, nextModel: chosen } });
      await expect.poll(() => page.events.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { next: { model: chosen, summary: "none" } } });
      expect(second.requests).toEqual([]);

      const view = await ada.say(id, "two");
      expect(view.conversation).toMatchObject({ model: chosen, nextModel: null });
      expect(reasons(view)).toEqual(["start", "model"]);
      expect(second.requests).toHaveLength(1);
      expect(view.context?.next).toBeUndefined();
    } finally { close(); }
  });

  it("is changed by the same call that changes the rest, and not at all when it is refused", async () => {
    const { ada, second, save, main, close } = await withTwo();
    try {
      const { id: connectionId } = await save(ada, "shared");
      const { id } = await ada.call("conversations.create", { kind: "chat" });
      await ada.say(id, "one");
      expect(await ada.call("conversations.update", { id, model: { connectionId, model: "model-b" }, effort: "low" })).toMatchObject({ effort: "low", nextModel: { model: "model-b" } });
      expect(await ada.call("conversations.update", { id, model: main })).toMatchObject({ model: main, nextModel: null });
      await expect(ada.call("conversations.update", { id, model: { connectionId, model: "fake-embed" }, effort: "high" })).rejects.toThrow(/embedding model/);
      await save(ada, "shared", { id: connectionId, enabled: false });
      await expect(ada.call("conversations.update", { id, model: { connectionId, model: "model-b" }, effort: "high" })).rejects.toThrow(/switched off/);
      expect((await ada.call("conversations.open", { id })).conversation).toMatchObject({ effort: "low", nextModel: null });
      expect(second.requests).toEqual([]);
    } finally { close(); }
  });

  it("cannot be on somebody else's connection, neither for the next message nor for another answer", async () => {
    const { server, ada, second, save, close } = await withTwo();
    try {
      const { id: connectionId } = await save(ada, "personal");
      const bob = await member(server, ada);
      const { id } = await bob.call("conversations.create", { kind: "chat" });
      const view = await bob.say(id, "one");
      const model = { connectionId, model: "model-b" };
      const eventId = view.events.find((event) => event.kind === "user")?.id as string;
      await expect(bob.call("conversations.update", { id, model })).rejects.toMatchObject({ code: "not-found" });
      await expect(bob.call("conversations.regenerate", { id, eventId, model })).rejects.toMatchObject({ code: "not-found" });
      // Nor can she choose for his chat.
      await expect(ada.call("conversations.update", { id, model })).rejects.toMatchObject({ code: "not-found" });
      expect((await bob.call("conversations.open", { id })).conversation.nextModel).toBeNull();
      expect(second.requests).toEqual([]);
    } finally { close(); }
  });

  it("is still chosen after a restart, and an older chat has none", async () => {
    const first = await startTestServer();
    const second = new FakeModel(() => ({ text: "From the second." }));
    second.modelName = "model-b";
    const listener = await second.listen(0);
    let running = first;
    try {
      const ada = await first.administrator();
      const { id: connectionId } = await ada.confirmed("models.saveConnection", { name: "Study", kind: "openai", address: addressOf((listener.address() as { port: number }).port), scope: "shared", enabled: true, allowPrivate: true });
      const { id } = await ada.call("conversations.create", { kind: "chat" });
      const { id: older } = await ada.call("conversations.create", { kind: "chat" });
      await ada.say(id, "one");
      await ada.call("conversations.update", { id, model: { connectionId, model: "model-b" } });
      const { db } = first.core.services.spaces.get(first.core.services.accounts.users()[0]?.id as string);
      const { nextModel: _none, ...body } = JSON.parse(String(db.get("SELECT body FROM conversations WHERE id = ?", older)?.body)) as Record<string, unknown>;
      db.run("UPDATE conversations SET body = ? WHERE id = ?", JSON.stringify(body), older);
      await first.stop();
      running = await startTestServer({ dir: first.dir });
      const again = new TestClient(running.port);
      await again.signIn("signin", { username: "ada", password: ada.password });
      await again.connect();
      expect((await again.call("conversations.open", { id })).conversation).toMatchObject({ nextModel: { connectionId, model: "model-b" } });
      expect((await again.call("conversations.open", { id: older })).conversation.nextModel).toBeNull();
      const view = await again.say(id, "two");
      expect(view.events.at(-1)?.body).toMatchObject({ text: "From the second." });
      expect(reasons(view)).toEqual(["start", "model"]);
    } finally { await running.stop(); listener.closeAllConnections(); listener.close(); }
  }, 60_000);
});
