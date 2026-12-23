import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FolderTurns } from "../../../packages/core/src/folders/turns.ts";
import { member, results, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";

vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "test" }) as never }));
vi.setConfig({ testTimeout: 60_000 });

const waits = "Other work is changing files here. This waits until it has finished.";
const calls = (name: string, args: Record<string, unknown>): FakeReply => ({ calls: [{ name, args }] });
const write = (path: string, content: string) => calls("write", { path, content });
const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;

/** Two people who may both change one folder. The model does for each conversation what stands under the word it was sent last. */
async function begin() {
  const root = mkdtempSync(join(tmpdir(), "nh-turns-"));
  mkdirSync(join(root, "papers"));
  writeFileSync(join(root, "papers", "a.txt"), "one\n");
  const { ada, server } = await start({ env: { NH_OFFERED_DIR: root } });
  const bob = await member(server, ada);
  await ada.confirmed("folders.save", { name: "papers", writable: true, people: [await idOf(ada), await idOf(bob)] });
  const plays: Record<string, FakeReply[]> = {};
  server.model.script = (request: FakeRequest) => {
    const from = request.messages.findLastIndex((message) => message.role === "user" && /\[\w+\]/.test(JSON.stringify(message.content)));
    const word = /\[(\w+)\]/.exec(JSON.stringify(request.messages[from]?.content))?.[1] ?? "";
    return plays[word]?.[request.messages.slice(from).filter((message) => message.role === "assistant").length] ?? { text: "done" };
  };
  const agent = async (client: TestClient, mode: "ask" | "auto-run" | "plan" = "auto-run") => {
    const workspace = await client.call("workspaces.create", { name: "p", kind: "offered", offered: "papers" });
    const { id } = await client.confirmed("conversations.create", { kind: "agent", workspaceId: workspace.id, mode });
    // What a call says while it runs goes to whoever has the conversation open.
    await client.call("conversations.open", { id });
    return id;
  };
  const view = (client: TestClient, id: string) => client.call("conversations.open", { id });
  const send = (client: TestClient, id: string, word: string) => client.call("conversations.send", { id, text: `[${word}]` });
  const question = async (client: TestClient, id: string) => {
    await expect.poll(async () => (await view(client, id)).pending.length, { timeout: 20_000 }).toBe(1);
    return (await view(client, id)).pending[0]?.id as string;
  };
  const allow = (client: TestClient, id: string, requestId: string) => client.call("conversations.answer", { id, requestId, answer: { kind: "permission", allow: true } });
  const said = (client: TestClient, id: string) => client.events.flatMap((event) => (event.type === "conversation.delta" && event.id === id && event.part === "output" ? [event.text] : [])).join("");
  const isWaiting = (client: TestClient, id: string) => expect.poll(() => said(client, id), { timeout: 20_000 }).toBe(waits);
  return { ada, bob, server, plays, agent, view, send, question, allow, said, isWaiting, text: (name: string) => readFileSync(join(root, "papers", name), "utf8") };
}

describe("two conversations that change files in one folder", () => {
  it("do so one after the other, and both changes are there", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
    h.plays.first = [write("a.txt", "one\ntwo\n")];
    h.plays.second = [calls("read", { path: "a.txt" }), calls("edit", { path: "a.txt", old_text: "one", new_text: "1" })];
    await h.send(h.ada, hers, "first");
    const question = await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    await h.isWaiting(h.bob, his);
    // Reading did not wait.
    expect(results(await h.view(h.bob, his)).map(({ name, ok }) => [name, ok])).toEqual([["read", true]]);
    expect(h.text("a.txt")).toBe("one\n");
    await h.allow(h.ada, hers, question);
    await h.ada.settled(hers);
    const after = results(await h.bob.settled(his));
    // What was written meanwhile he has not read yet, so nothing of it is lost.
    expect(after.at(-1)).toMatchObject({ name: "edit", ok: false, text: "The file changed since it was read. Read it again." });
    expect(h.text("a.txt")).toBe("one\ntwo\n");
    await h.send(h.bob, his, "second");
    expect(results(await h.bob.settled(his)).at(-1)).toMatchObject({ name: "edit", ok: true });
    expect(h.text("a.txt")).toBe("1\ntwo\n");
    expect(h.said(h.ada, hers)).toBe("");
  });

  it("both change it when the second had not read it", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
    h.plays.first = [calls("edit", { path: "a.txt", old_text: "one", new_text: "one\ntwo" })];
    h.plays.second = [calls("edit", { path: "a.txt", old_text: "one", new_text: "1" })];
    await h.send(h.ada, hers, "first");
    const question = await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    await h.isWaiting(h.bob, his);
    await h.allow(h.ada, hers, question);
    expect(results(await h.bob.settled(his)).at(-1)).toMatchObject({ ok: true });
    expect(h.text("a.txt")).toBe("1\ntwo\n");
  });

  it("replace nothing that was written while they waited, whether the file was there before or not", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
    h.plays.first = [write("a.txt", "hers"), write("new.txt", "hers")];
    h.plays.second = [write("new.txt", "his")];
    h.plays.third = [write("a.txt", "his")];
    const other = await h.agent(h.bob);
    await h.send(h.ada, hers, "first");
    const question = await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    await h.send(h.bob, other, "third");
    await h.isWaiting(h.bob, his);
    await h.isWaiting(h.bob, other);
    await h.allow(h.ada, hers, question);
    await expect.poll(() => h.text("a.txt"), { timeout: 20_000 }).toBe("hers");
    await h.allow(h.ada, hers, await h.question(h.ada, hers));
    for (const id of [his, other]) expect(results(await h.bob.settled(id)).at(-1)).toMatchObject({ ok: false, text: "The file changed since it was read. Read it again." });
    expect([h.text("a.txt"), h.text("new.txt")]).toEqual(["hers", "hers"]);
  });

  it("wait for no helper of their own, while others wait for it", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
    h.plays.first = [write("mine.txt", "x"), calls("delegate", { tasks: [{ id: "part", helper: "builder", task: "[helper]" }] })];
    h.plays.helper = [write("helper.txt", "x")];
    h.plays.second = [write("his.txt", "x")];
    await h.send(h.ada, hers, "first");
    await h.allow(h.ada, hers, await h.question(h.ada, hers));
    // The helper asks, so it had the turn at once.
    const question = await h.question(h.ada, hers);
    expect(h.text("mine.txt")).toBe("x");
    await h.send(h.bob, his, "second");
    await h.isWaiting(h.bob, his);
    await h.allow(h.ada, hers, question);
    await h.ada.settled(hers);
    expect(h.text("helper.txt")).toBe("x");
    await h.bob.settled(his);
    expect(h.text("his.txt")).toBe("x");
  });

  it("end within a second when they are stopped while they wait, and a stopped one keeps nobody waiting", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
    h.plays.first = [write("a.txt", "hers")];
    h.plays.second = [write("a.txt", "his")];
    await h.send(h.ada, hers, "first");
    await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    await h.isWaiting(h.bob, his);
    const from = performance.now();
    await h.bob.call("conversations.stop", { id: his });
    expect(performance.now() - from).toBeLessThan(1000);
    expect((await h.view(h.bob, his)).conversation.activity).toBe("idle");
    expect(h.text("a.txt")).toBe("one\n");
    await h.send(h.bob, his, "second");
    await expect.poll(() => h.said(h.bob, his), { timeout: 20_000 }).toBe(waits + waits);
    await h.ada.call("conversations.stop", { id: hers });
    await h.bob.settled(his);
    expect(h.text("a.txt")).toBe("his");
  });

  it("change nothing once the turn comes when the person was taken off the list meanwhile", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
    h.plays.first = [write("a.txt", "hers")];
    h.plays.second = [write("his.txt", "x"), write("a.txt", "his")];
    await h.send(h.ada, hers, "first");
    const question = await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    await h.isWaiting(h.bob, his);
    await h.ada.confirmed("folders.save", { name: "papers", writable: true, people: [await idOf(h.ada)] });
    await h.allow(h.ada, hers, question);
    expect(results(await h.bob.settled(his)).map(({ ok, text }) => [ok, text])).toEqual([[false, "That folder no longer exists."], [false, "That folder no longer exists."]]);
    expect(h.text("a.txt")).toBe("hers");
    expect(() => h.text("his.txt")).toThrow();
  });

  it("do not wait for one that changed something earlier and now only looks", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada), await h.agent(h.bob)];
    h.plays.first = [write("mine.txt", "x")];
    h.plays.looks = [calls("ask_user", { question: "What next?" })];
    h.plays.second = [write("his.txt", "x")];
    await h.send(h.ada, hers, "first");
    await h.ada.settled(hers);
    await h.send(h.ada, hers, "looks");
    await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    await h.bob.settled(his);
    expect([h.text("his.txt"), h.said(h.bob, his)]).toEqual(["x", ""]);
  });

  it("take no turn in plan mode, or for a file that lies elsewhere", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob, "plan")];
    h.plays.first = [write("a.txt", "hers")];
    h.plays.second = [write("a.txt", "his")];
    h.plays.elsewhere = [write("/tmp/notes.txt", "x")];
    await h.send(h.ada, hers, "first");
    await h.question(h.ada, hers);
    await h.send(h.bob, his, "second");
    expect(results(await h.bob.settled(his)).at(-1)?.text).toContain("Plan mode is on");
    const other = await h.agent(h.bob);
    await h.send(h.bob, other, "elsewhere");
    expect(results(await h.bob.settled(other)).at(-1)).toMatchObject({ ok: true });
    expect([h.said(h.bob, his), h.said(h.bob, other)]).toEqual(["", ""]);
  });

  it("tell the model when the turn did not come", async () => {
    const h = await begin();
    const take = FolderTurns.prototype.take;
    const spy = vi.spyOn(FolderTurns.prototype, "take").mockImplementation(function (this: FolderTurns, name, owner, signal, waiting) { return take.call(this, name, owner, signal, waiting, 100); });
    try {
      const [hers, his] = [await h.agent(h.ada, "ask"), await h.agent(h.bob)];
      h.plays.first = [write("a.txt", "hers")];
      h.plays.second = [write("a.txt", "his")];
      await h.send(h.ada, hers, "first");
      await h.question(h.ada, hers);
      await h.send(h.bob, his, "second");
      expect(results(await h.bob.settled(his)).at(-1)).toMatchObject({ ok: false, text: "Other work is still changing files in this folder, so nothing was changed. Tell the user, and try again later." });
      expect(h.text("a.txt")).toBe("one\n");
    } finally { spy.mockRestore(); }
  });
});
