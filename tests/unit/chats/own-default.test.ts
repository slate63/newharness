import { describe, expect, it } from "vitest";
import type { Connection, ModelRef } from "../../../packages/protocol/src/index.ts";
import { member, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";

const model = "fake-model";
const save = (client: TestClient, port: number, more: { id?: string; name?: string; scope?: Connection["scope"]; enabled?: boolean } = {}) =>
  client.confirmed("models.saveConnection", { name: "Study", kind: "openai", address: `http://127.0.0.1:${port}`, scope: "shared", enabled: true, ...more });
const choose = (client: TestClient, ref: ModelRef | null, effort: "off" | "high" | null = null) => client.call("settings.update", { newChat: { model: ref, effort } });
const fresh = (client: TestClient) => client.call("conversations.create", { kind: "chat" });

/** A server with a main model and a second connection that Ada can choose for herself. */
async function withTwo() {
  const { server, ada } = await start();
  const study = await save(ada, server.modelPort);
  expect(study.models.map(({ id }) => id)).toContain(model);
  const main = (await ada.call("models.roles", {})).main as ModelRef;
  expect(main.connectionId).not.toBe(study.id);
  return { server, ada, study, main, own: { connectionId: study.id, model } };
}

describe("a person's own model and effort for new chats", () => {
  it("are none at first, so the main model and the usual effort count", async () => {
    const { ada, main } = await withTwo();
    expect((await ada.call("settings.get", {})).newChat).toEqual({ model: null, effort: null });
    expect(await fresh(ada)).toMatchObject({ model: main, effort: "medium" });
  });

  it("count for a chat and for agent work that name none, and give way to what is named", async () => {
    const { ada, main, own } = await withTwo();
    await choose(ada, own, "high");
    expect(await fresh(ada)).toMatchObject({ model: own, effort: "high" });
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
    expect(await ada.call("conversations.create", { kind: "agent", workspaceId })).toMatchObject({ model: own, effort: "high" });
    expect(await ada.call("conversations.create", { kind: "chat", model: main, effort: "low" })).toMatchObject({ model: main, effort: "low" });
    // One of the two alone.
    await choose(ada, null, "off");
    expect(await fresh(ada)).toMatchObject({ model: main, effort: "off" });
  });

  it("do not stop a new chat when the model is switched off, hidden or gone: the main model counts, and the effort stays", async () => {
    const { server, ada, study, main, own } = await withTwo();
    await choose(ada, own, "high");
    await save(ada, server.modelPort, { id: study.id, enabled: false });
    expect(await fresh(ada)).toMatchObject({ model: main, effort: "high" });
    // The choice is kept for when it is back.
    await save(ada, server.modelPort, { id: study.id });
    expect(await fresh(ada)).toMatchObject({ model: own });
    await ada.call("models.updateModel", { ref: own, hidden: true });
    expect(await fresh(ada)).toMatchObject({ model: main });
    await ada.call("models.updateModel", { ref: own, hidden: false });
    await choose(ada, { ...own, model: "a-model-it-does-not-have" });
    expect(await fresh(ada)).toMatchObject({ model: main });
    await choose(ada, own);
    await ada.confirmed("models.deleteConnection", { id: study.id });
    expect(await fresh(ada)).toMatchObject({ model: main });
  });

  it("stay as they are when another setting is saved", async () => {
    const { ada, own } = await withTwo();
    await choose(ada, own, "high");
    expect(await ada.call("settings.update", { theme: "dark" })).toMatchObject({ theme: "dark", newChat: { model: own, effort: "high" } });
    expect((await ada.call("settings.get", {})).newChat).toEqual({ model: own, effort: "high" });
  });

  it("are one person's alone, and never lead to another person's connection", async () => {
    const { server, ada, main, own } = await withTwo();
    const bob = await member(server, ada);
    await choose(ada, own, "high");
    expect((await bob.call("settings.get", {})).newChat).toEqual({ model: null, effort: null });
    expect(await fresh(bob)).toMatchObject({ model: main, effort: "medium" });
    const { id } = await save(bob, server.modelPort, { name: "Bob's own", scope: "personal" });
    await choose(bob, { connectionId: id, model });
    expect((await fresh(bob)).model).toEqual({ connectionId: id, model });
    await choose(ada, { connectionId: id, model });
    expect((await fresh(ada)).model).toEqual(main);
  });

  it("do not touch jobs", async () => {
    const { ada, main, own } = await withTwo();
    await choose(ada, own, "high");
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
    const job = await ada.confirmed("jobs.create", { prompt: "Look around", workspaceId, mode: "ask" });
    const { conversation } = await ada.call("conversations.open", { id: job.conversationId });
    expect(conversation).toMatchObject({ model: main, effort: "medium" });
  });
});
