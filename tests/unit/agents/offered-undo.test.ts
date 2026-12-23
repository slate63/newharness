import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { workFiles } from "../../../packages/core/src/workfiles/workfiles.ts";
import { member, results, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";

/** A NAS without the command sandbox. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "test" }) as never }));
vi.setConfig({ testTimeout: 60_000 });

const lost = "This file has changed since. Undo would lose that.";
const singly = "In this folder, put single files back under Changes.";
const calls = (name: string, args: Record<string, unknown>): FakeReply => ({ calls: [{ name, args }] });
const write = (path: string, content: string) => calls("write", { path, content });
const edit = (path: string, old_text: string, new_text: string) => calls("edit", { path, old_text, new_text });
const move = (path: string, move_to: string) => calls("write", { path, move_to });
const remove = (path: string) => calls("write", { path, delete: true });
const read = (path: string) => calls("read", { path });
const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;

/** A folder that Ada and Bob may both change, with one file in it. */
async function begin() {
  const root = mkdtempSync(join(tmpdir(), "nh-undo-"));
  const papers = join(root, "papers");
  mkdirSync(papers);
  writeFileSync(join(papers, "a.txt"), "one\n");
  const { ada, server } = await start({ env: { NH_OFFERED_DIR: root } });
  const bob = await member(server, ada);
  const people = [await idOf(ada), await idOf(bob)];
  const offer = (who = people, writable = true) => ada.confirmed("folders.save", { name: "papers", writable, people: who });
  await offer();
  const place = async (client: TestClient) => (await client.call("workspaces.create", { name: "p", kind: "offered", offered: "papers" })).id;
  const agent = async (client: TestClient, more: { incognito?: boolean } = {}) => (await client.confirmed("conversations.create", { kind: "agent", workspaceId: await place(client), mode: "auto-run", ...more })).id;
  /** One message, in which the model makes these calls one after another, all of which work. */
  const does = async (client: TestClient, id: string, ...replies: FakeReply[]) => {
    const before = results(await client.call("conversations.open", { id })).length;
    let next = 0;
    server.model.script = () => replies[next++] ?? { text: "done" };
    const view = await client.say(id, "go");
    const said = results(view).slice(before);
    expect(said.map(({ ok, text }) => (ok ? "" : text))).toEqual(replies.map(() => ""));
    return view.events.findLast((event) => event.kind === "user")?.id as string;
  };
  const overview = (client: TestClient, conversationId: string) => client.call("changes.overview", { conversationId });
  const listed = async (client: TestClient, id: string) => (await overview(client, id)).changes.map(({ path, status, undo }) => [path, status, undo]);
  const back = (client: TestClient, conversationId: string, path: string) => client.call("changes.revert", { conversationId, path });
  return {
    root, papers, ada, bob, server, people, offer, place, agent, does, overview, listed, back, space: server.core.services.spaces.get(people[0] as string),
    put: (path: string, text: string) => writeFileSync(join(papers, path), text), text: (path: string) => readFileSync(join(papers, path), "utf8"), names: () => readdirSync(papers).sort(),
  };
}

/** A conversation that hands one task to a builder, which plays its turns. */
const handsOn = (turns: FakeReply[]) => (request: FakeRequest): FakeReply => {
  const turn = request.messages.slice(request.messages.findLastIndex((message) => message.role === "user")).filter((message) => message.role === "assistant").length;
  if (JSON.stringify(request.messages.find((message) => message.role === "user")?.content).includes("[part]")) return turns[turn] ?? { text: "my report" };
  return turn === 0 ? calls("delegate", { tasks: [{ id: "a", helper: "builder", task: "[part]", files: ["*.txt"] }] }) : { text: "All handed on." };
};

describe("in a folder of the server's machine a file goes back", () => {
  it("to what it was before the first of several changes, and the model is told", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    expect(await h.overview(h.ada, id)).toEqual({ source: "snapshots", why: "nothing-yet", reason: "", since: null, rewind: false, changes: [] });
    await h.does(h.ada, id, edit("a.txt", "one", "two"), edit("a.txt", "two", "three"), edit("a.txt", "three", "four"));
    const shown = await h.overview(h.ada, id);
    expect(shown).toMatchObject({ source: "snapshots", why: "", reason: "", since: null, rewind: false, changes: [{ path: "a.txt", status: "modified", added: 1, removed: 1, binary: false, undo: true }] });
    expect(shown.changes[0]?.diff).toContain("-one\n+four\n");
    expect(shown.changes[0]?.diff).not.toContain("two");
    const { undo: _undo, ...change } = shown.changes[0] as (typeof shown.changes)[number];
    expect(await h.ada.call("changes.list", { conversationId: id })).toEqual([change]);

    expect(await h.back(h.ada, id, "a.txt")).toEqual([]);
    expect(h.text("a.txt")).toBe("one\n");
    // It is a change of the person's own, which can be undone in its turn.
    const [last] = await h.ada.call("workspaces.fileHistory", { id: await h.place(h.ada), path: "a.txt" });
    expect(last).toMatchObject({ by: "person", what: "changed", undoable: true });
    await h.does(h.ada, id, read("a.txt"));
    expect(JSON.stringify(h.server.model.requests.at(-1)?.messages)).toContain("The user put a.txt back");
    await h.ada.call("workspaces.undoFile", { id: await h.place(h.ada), act: last?.act as string });
    expect(h.text("a.txt")).toBe("four\n");
  });

  it("only while nobody has changed it since, and what they wrote is not shown", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, edit("a.txt", "one", "two"));
    h.put("a.txt", "two\nby hand\n");
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "modified", true]]);
    const [change] = (await h.overview(h.ada, id)).changes;
    expect(change?.diff).toContain("+two");
    expect(change?.diff).not.toContain("by hand");
    await expect(h.back(h.ada, id, "a.txt")).rejects.toMatchObject({ code: "conflict", message: lost });
    expect(h.text("a.txt")).toBe("two\nby hand\n");
    // Deleted by somebody else.
    rmSync(join(h.papers, "a.txt"));
    await expect(h.back(h.ada, id, "a.txt")).rejects.toThrow(lost);
    expect(h.names()).toEqual([]);
    // Somebody put it back themselves, so there is nothing left to do.
    h.put("a.txt", "one\n");
    expect(await h.listed(h.ada, id)).toEqual([]);
  });

  it("no further than to what somebody else wrote between two changes", async () => {
    const h = await begin();
    const [hers, his] = [await h.agent(h.ada), await h.agent(h.bob)];
    await h.does(h.ada, hers, edit("a.txt", "one", "two"));
    await h.does(h.bob, his, edit("a.txt", "two", "two\nby Bob"));
    await expect(h.back(h.ada, hers, "a.txt")).rejects.toThrow(lost);
    await h.does(h.ada, hers, read("a.txt"), edit("a.txt", "two", "three"));
    const [change] = (await h.overview(h.ada, hers)).changes;
    expect(change?.diff).toContain("-two\n+three\n by Bob\n");
    await h.back(h.ada, hers, "a.txt");
    expect(h.text("a.txt")).toBe("two\nby Bob\n");
    // Now it is what his work left, so his goes back as well.
    await h.back(h.bob, his, "a.txt");
    expect(h.text("a.txt")).toBe("two\n");
  });

  it("and is removed when it was new, and there again when it was deleted", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, write("new.txt", "new"), remove("a.txt"), write("gone.txt", "x"), remove("gone.txt"));
    expect(h.names()).toEqual(["new.txt"]);
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "deleted", true], ["new.txt", "added", true]]);
    expect((await h.back(h.ada, id, "new.txt")).map(({ path }) => path)).toEqual(["a.txt"]);
    expect(h.names()).toEqual([]);
    await h.back(h.ada, id, "a.txt");
    expect([h.names(), h.text("a.txt")]).toEqual([["a.txt"], "one\n"]);
    for (const path of ["a.txt", "none.txt", "../a.txt"]) await expect(h.back(h.ada, id, path), path).rejects.toMatchObject({ code: "not-found", message: "That file has not changed." });
  });

  it("together with its other name when it was moved, whichever of the two is chosen", async () => {
    const h = await begin();
    for (const chosen of ["a.txt", "c.txt"]) {
      const id = await h.agent(h.ada);
      await h.does(h.ada, id, move("a.txt", "b.txt"), move("b.txt", "c.txt"));
      expect(await h.listed(h.ada, id)).toEqual([["a.txt", "deleted", true], ["c.txt", "added", true]]);
      expect((await h.overview(h.ada, id)).changes.map(({ binary, added, removed }) => [binary, added, removed])).toEqual([[false, 0, 1], [false, 1, 0]]);
      expect(await h.back(h.ada, id, chosen)).toEqual([]);
      expect([h.names(), h.text("a.txt")]).toEqual([["a.txt"], "one\n"]);
    }
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, move("a.txt", "b.txt"), edit("b.txt", "one", "two"), write("a.txt", "other"));
    await h.back(h.ada, id, "b.txt");
    expect([h.names(), h.text("a.txt")]).toEqual([["a.txt"], "one\n"]);
  });

  it("also when two files changed places", async () => {
    const h = await begin();
    h.put("b.txt", "b\n");
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, move("a.txt", "t.txt"), move("b.txt", "a.txt"), move("t.txt", "b.txt"));
    expect([h.text("a.txt"), h.text("b.txt")]).toEqual(["b\n", "one\n"]);
    await h.back(h.ada, id, "a.txt");
    expect([h.names(), h.text("a.txt"), h.text("b.txt")]).toEqual([["a.txt", "b.txt"], "one\n", "b\n"]);
  });

  it("but not a moved one that somebody changed under its new name", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, move("a.txt", "b.txt"));
    h.put("b.txt", "by hand");
    for (const path of ["a.txt", "b.txt"]) await expect(h.back(h.ada, id, path), path).rejects.toThrow(lost);
    expect([h.names(), h.text("b.txt")]).toEqual([["b.txt"], "by hand"]);
    expect(JSON.stringify(await h.overview(h.ada, id))).not.toContain("by hand");
    // What the assistant changes after that is its own again. What was moved is nowhere any more, so it cannot be offered.
    await h.does(h.ada, id, read("b.txt"), write("b.txt", "by the assistant"));
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "deleted", false], ["b.txt", "modified", true]]);
    await expect(h.back(h.ada, id, "a.txt")).rejects.toMatchObject({ code: "conflict" });
    await h.back(h.ada, id, "b.txt");
    expect([h.names(), h.text("b.txt")]).toEqual([["b.txt"], "by hand"]);
  });

  it("when a helper changed it, whose own conversation is gone by then", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    h.server.model.script = handsOn([edit("a.txt", "one", "two")]);
    await h.ada.say(id, "go");
    expect(h.text("a.txt")).toBe("two\n");
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "modified", true]]);
    expect(h.space.conversations.all().map((each) => each.id)).toEqual([id]);
    await h.back(h.ada, id, "a.txt");
    expect(h.text("a.txt")).toBe("one\n");
  });

  it("in an incognito conversation too, of which nothing is written down", async () => {
    const h = await begin();
    const id = await h.agent(h.ada, { incognito: true });
    await h.does(h.ada, id, edit("a.txt", "one", "two"));
    expect(h.space.db.all("SELECT conversation_id FROM kept_files").map((row) => row.conversation_id)).toEqual([null]);
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "modified", true]]);
    expect(await h.listed(h.ada, await h.agent(h.ada))).toEqual([]);
    await h.back(h.ada, id, "a.txt");
    expect(h.text("a.txt")).toBe("one\n");
  });

  it("not while its own conversation works, and not where only reading is allowed by now", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, edit("a.txt", "one", "two"));
    h.server.model.script = () => ({ text: "done", delayMs: 60_000 });
    await h.ada.call("conversations.send", { id, text: "go" });
    await expect(h.back(h.ada, id, "a.txt")).rejects.toMatchObject({ code: "conflict" });
    await h.ada.call("conversations.stop", { id });
    await h.ada.settled(id);
    await h.offer(h.people, false);
    await expect(h.back(h.ada, id, "a.txt")).rejects.toMatchObject({ code: "refused" });
    expect(h.text("a.txt")).toBe("two\n");
    // Whoever may not use the folder any more reads what their own conversation did, and why nothing can be done.
    await h.offer(h.people.slice(1));
    expect(await h.overview(h.ada, id)).toMatchObject({ source: "edits", why: "not-here", reason: "That folder no longer exists.", rewind: false, changes: [{ path: "a.txt", undo: false }] });
    await expect(h.back(h.ada, id, "a.txt")).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("what a person sees and does in such a folder", () => {
  it("is only what their own conversation did", async () => {
    const h = await begin();
    const [hers, other, his] = [await h.agent(h.ada), await h.agent(h.ada), await h.agent(h.bob)];
    await h.does(h.bob, his, edit("a.txt", "one", "by Bob"), write("bob.txt", "secret of Bob"));
    await h.does(h.ada, other, write("other.txt", "x"));
    await h.does(h.ada, hers, write("hers.txt", "y"));
    expect(await h.listed(h.ada, hers)).toEqual([["hers.txt", "added", true]]);
    expect(await h.listed(h.ada, other)).toEqual([["other.txt", "added", true]]);
    expect(await h.listed(h.bob, his)).toEqual([["a.txt", "modified", true], ["bob.txt", "added", true]]);
    for (const path of ["bob.txt", "a.txt", "other.txt"]) await expect(h.back(h.ada, hers, path), path).rejects.toThrow("That file has not changed.");
    for (const work of [h.overview(h.ada, his), h.back(h.ada, his, "a.txt")]) await expect(work).rejects.toMatchObject({ code: "not-found" });
    expect(h.names()).toEqual(["a.txt", "bob.txt", "hers.txt", "other.txt"]);
  });

  it("is never all files at once, and no state of the folder is saved", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    const first = await h.does(h.ada, id, edit("a.txt", "one", "two"));
    for (const what of ["files", "both"] as const) await expect(h.ada.call("changes.rewind", { conversationId: id, eventId: first, what })).rejects.toMatchObject({ message: singly });
    expect(h.space.db.all("SELECT * FROM checkpoints")).toEqual([]);
    await h.ada.call("changes.rewind", { conversationId: id, eventId: first, what: "conversation" });
    expect(h.text("a.txt")).toBe("two\n");
    // The file is still changed, so it can still go back.
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "modified", true]]);
    expect((await h.ada.call("workspaces.list", {}))[0]?.offered).toMatchObject({ undo: true });
    expect(JSON.stringify(h.server.model.requests.at(-1)?.messages)).toContain("Files can change between your calls. Change only what was asked for.");
  });

  it("stays safe when what was kept cannot be had, or how the file is now cannot be kept", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, edit("a.txt", "one", "two"));
    const { disk } = h.server.core.services;
    const room = vi.spyOn(disk, "ensureRoom").mockRejectedValue(Object.assign(new Error("full")));
    await expect(h.back(h.ada, id, "a.txt")).rejects.toThrow();
    room.mockRestore();
    expect(h.text("a.txt")).toBe("two\n");
    const missing = vi.spyOn(workFiles(h.server.core.services), "missing").mockImplementation(async (_space, hashes) => [...hashes]);
    expect(await h.listed(h.ada, id)).toEqual([["a.txt", "modified", false]]);
    await expect(h.back(h.ada, id, "a.txt")).rejects.toMatchObject({ code: "conflict", message: "What this file held before is not kept any more, so it cannot be put back." });
    missing.mockRestore();
    expect(h.text("a.txt")).toBe("two\n");
  });

  it("goes back 30 days", async () => {
    const h = await begin();
    const id = await h.agent(h.ada);
    await h.does(h.ada, id, edit("a.txt", "one", "two"));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * 86_400_000 });
    onTestFinished(() => { vi.useRealTimers(); });
    h.space.db.run("DELETE FROM kept_files WHERE at < ?", new Date(Date.now() - 30 * 86_400_000).toISOString());
    expect(await h.overview(h.ada, id)).toMatchObject({ why: "expired", changes: [] });
    expect(statSync(join(h.papers, "a.txt")).size).toBe(4);
    expect(existsSync(join(h.papers, ".git"))).toBe(false);
  });
});
