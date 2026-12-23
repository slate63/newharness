import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mayLook } from "../../../packages/core/src/chats/past.ts";
import { isShelf, moveToShelf, refuseShelf, shelfOf } from "../../../packages/core/src/items/shelf.ts";
import { exportEntries } from "../../../packages/core/src/server/export-everything.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { methods } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let space: UserSpace;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  space = server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
}, 60_000);
afterAll(() => server.stop());

const chat = async (more: { projectId?: string; incognito?: boolean } = {}) => (await ada.call("conversations.create", { kind: "chat", ...more })).id;
const make = (id: string, title = "Plan", content = "one") => server.core.services.panel.create(space, id, { type: "markdown", title, content, language: "" }, "user", { outside: true, webText: true });
const marks = (id: string) => space.db.get("SELECT outside, copied, web_text FROM panel_items WHERE id = ?", id);
const listed = async (conversationId: string) => (await ada.call("panel.list", { conversationId })).map(({ id }) => id);
const kept = () => listed(shelfOf(space));
const missing = { code: "not-found" };

describe("deleting a chat", () => {
  it("keeps its items in the library with every version, their entries and where their text came from", async () => {
    const { panel } = server.core.services;
    const id = await chat();
    const item = make(id);
    panel.update(space, id, item.id, "two");
    panel.update(space, id, item.id, "three");
    space.db.run("INSERT INTO panel_data (item_id, body, revision, updated_at) VALUES (?, ?, ?, ?)", item.id, '[["milk","yes"]]', 1, item.updatedAt);
    const before = panel.get(space, id, item.id);
    const moved: unknown[] = [];
    const listen = (_space: UserSpace, itemId: string, from: string, to: string) => { moved.push([itemId, from, to, space.has(from), panel.get(space, to, itemId).versions.length]); };
    panel.onMoved.push(listen);
    try { await ada.call("conversations.delete", { id, keepItems: true }); } finally { panel.onMoved.splice(panel.onMoved.indexOf(listen), 1); }
    const shelf = shelfOf(space);
    expect(moved).toEqual([[item.id, id, shelf, true, 3]]);
    expect(await ada.call("panel.list", { conversationId: shelf })).toEqual([{ ...before, conversationId: shelf }]);
    expect(await Promise.all([1, 2, 3].map(async (version) => (await ada.call("panel.content", { conversationId: shelf, id: item.id, version })).content))).toEqual(["one", "two", "three"]);
    expect(space.db.get("SELECT body FROM panel_data WHERE item_id = ?", item.id)).toEqual({ body: '[["milk","yes"]]' });
    expect(marks(item.id)).toEqual({ outside: 1, copied: 0, web_text: 1 });
    expect([space.has(id), existsSync(space.conversationFolder(id))]).toEqual([false, false]);
    await expect.poll(() => ada.events.some((event) => event.type === "panel.changed" && event.item.id === item.id && event.item.conversationId === shelf)).toBe(true);
  });
  it("takes them along when nobody asked to keep them", async () => {
    const id = await chat();
    const item = make(id);
    const before = await kept();
    await ada.call("conversations.delete", { id });
    expect([await kept(), marks(item.id), existsSync(space.conversationFolder(id))]).toEqual([before, undefined, false]);
  });
  it("leaves the chat whole when an item cannot be moved", async () => {
    const id = await chat();
    const items = [make(id, "One"), make(id, "Two")];
    const before = await kept();
    const run = space.db.run.bind(space.db);
    const broken = vi.spyOn(space.db, "run").mockImplementation((sql, ...values) => { if (sql.startsWith("UPDATE panel_items SET conversation_id")) throw new Error("The disk is full."); return run(sql, ...values); });
    try { await expect(ada.call("conversations.delete", { id, keepItems: true })).rejects.toMatchObject({ code: "internal" }); } finally { broken.mockRestore(); }
    expect((await listed(id)).toSorted()).toEqual(items.map((item) => item.id).toSorted());
    for (const item of items) expect((await ada.call("panel.content", { conversationId: id, id: item.id })).content).toBe("one");
    expect(await kept()).toEqual(before);
    expect(items.some((item) => existsSync(join(space.conversationFolder(shelfOf(space)), "panel", item.id)))).toBe(false);
  });
  it("does not end an incognito chat whose items were to be kept, because they are only in memory", async () => {
    const id = await chat({ incognito: true });
    const item = make(id);
    await expect(ada.call("conversations.delete", { id, keepItems: true })).rejects.toMatchObject({ code: "invalid" });
    expect(await listed(id)).toEqual([item.id]);
    const copy = await ada.call("panel.copyTo", { conversationId: id, id: item.id, to: { place: "library" } });
    await ada.call("conversations.delete", { id });
    expect(await ada.call("panel.content", { conversationId: copy.conversationId, id: copy.id })).toMatchObject({ content: "one" });
  });
});

describe("deleting a project", () => {
  const project = async () => (await ada.call("projects.create", { name: "Trip" })).id;
  it("keeps the items of all its chats when asked to, also of archived ones", async () => {
    const projectId = await project();
    const [one, two] = [await chat({ projectId }), await chat({ projectId })];
    const items = [make(one), make(two)].map(({ id }) => id);
    await ada.call("conversations.update", { id: two, archived: true });
    await ada.call("projects.delete", { id: projectId, conversations: true, keepItems: true });
    expect(await kept()).toEqual(expect.arrayContaining(items));
    expect([space.has(one), space.has(two)]).toEqual([false, false]);
  });
  it("goes for the chats of its jobs too, which say what project they are in", async () => {
    const projectId = await project();
    const { jobs } = server.core.services;
    const job = jobs.create(space, { kind: "chat", prompt: "News", workspaceId: null, projectId, mode: "ask", web: false });
    await expect.poll(() => jobs.get(space, job.id).state).toBe("finished");
    expect(await ada.call("jobs.list", {})).toMatchObject([{ id: job.id, projectId }]);
    const item = make(job.conversationId);
    await ada.call("projects.delete", { id: projectId, conversations: true, keepItems: true });
    expect(await kept()).toContain(item.id);
  });
  it("deletes them with the chats otherwise, and moves nothing when the chats stay", async () => {
    const [gone, staying] = [await project(), await project()];
    const [one, two] = [await chat({ projectId: gone }), await chat({ projectId: staying })];
    const [lost, still] = [make(one), make(two)];
    const before = await kept();
    await ada.call("projects.delete", { id: gone, conversations: true });
    await ada.call("projects.delete", { id: staying, conversations: false, keepItems: true });
    expect([marks(lost.id), await listed(two), await kept()]).toEqual([undefined, [still.id], before]);
  });
});

describe("the library", () => {
  it("takes a new item and a copy without a chat, and works like any other place for them", async () => {
    const made = await ada.call("panel.create", { type: "markdown", title: "Letter", content: "a" });
    const conversationId = shelfOf(space);
    expect(made).toMatchObject({ conversationId, title: "Letter", outside: false });
    const from = await chat();
    const item = make(from);
    const copy = await ada.call("panel.copyTo", { conversationId: from, id: item.id, to: { place: "library" } });
    expect(copy).toMatchObject({ conversationId, versions: [{ number: 1 }] });
    expect([marks(copy.id), await listed(from)]).toEqual([{ outside: 1, copied: 1, web_text: 1 }, [item.id]]);

    const of = { conversationId, id: made.id };
    const { hash } = await ada.call("panel.content", of);
    await ada.call("panel.save", { ...of, baseHash: hash, content: "b" });
    server.core.services.panel.update(space, conversationId, made.id, "c");
    await ada.call("panel.restore", { ...of, version: 1 });
    expect((await ada.call("panel.content", of)).content).toBe("b");
    // It is no conversation, so nothing is told to a model there.
    expect(space.conversations.events(conversationId)).toEqual([]);
    expect((await ada.call("panel.frame", { ...of, theme: "light" })).url).toContain("/panel/");
    const there = await ada.call("panel.copyTo", { ...of, to: { place: "chat", id: from } });
    expect(await listed(from)).toEqual(expect.arrayContaining([item.id, there.id]));
    await ada.call("panel.delete", of);
    expect(await kept()).not.toContain(made.id);
  });
  it("is one place for each person", async () => {
    const id = shelfOf(space);
    expect([shelfOf(space), isShelf(space, id), isShelf(space, await chat())]).toEqual([id, true, false]);
    const bob = await server.core.services.accounts.create("bob", "correct horse battery", "member");
    const his = new TestClient(server.port);
    await his.signIn("signin", { username: "bob", password: his.password });
    await his.connect();
    const { conversationId } = await his.call("panel.create", { type: "markdown", title: "His", content: "x" });
    expect(conversationId).toBe(shelfOf(server.core.services.spaces.get(bob.id)));
    expect(conversationId).not.toBe(id);
    await expect(his.call("panel.list", { conversationId: id })).rejects.toMatchObject(missing);
    expect(await kept()).not.toContain((await his.call("panel.list", { conversationId }))[0]?.id);
    his.close();
  });
  it("needs no model, and is not made for a chat without items", async () => {
    const { accounts, connections, panel, spaces } = server.core.services;
    const { id } = await accounts.create("cleo", "correct horse battery", "member");
    const hers = spaces.get(id);
    const made = hers.createConversation({ kind: "chat", pinned: false, incognito: false, projectId: null, workspaceId: null, model: { connectionId: "x", model: "x" }, window: "chat", effort: "off", mode: "ask", instructions: "" });
    expect([moveToShelf(panel, hers, made.id), hers.conversations.all()]).toEqual([0, [made]]);
    const client = new TestClient(server.port);
    await client.signIn("signin", { username: "cleo", password: client.password });
    await client.connect();
    const none = vi.spyOn(connections, "defaultModel").mockReturnValue(undefined);
    try { expect(await client.call("panel.create", { type: "markdown", title: "Note", content: "x" })).toMatchObject({ title: "Note" }); } finally { none.mockRestore(); client.close(); }
  });
  it("shows in no list and no search", async () => {
    const id = shelfOf(space);
    const lists = [await ada.call("conversations.list", {}), await ada.call("conversations.list", { archived: true }), await ada.call("conversations.list", { projectId: null }), await ada.call("search", { query: "Library" }), await ada.call("jobs.list", {})];
    expect(JSON.stringify(lists)).not.toContain(id);
    expect(mayLook(space, space.conversation(await chat()), space.conversation(id))).toBe(false);
  });
  it("is in the export", async () => {
    const { services } = server.core;
    const made = await ada.call("panel.create", { type: "markdown", title: "Taken along", content: "x" });
    const paths: string[] = [];
    for await (const { path } of exportEntries(services, space, services.accounts.users()[0] as never, {})) paths.push(path);
    expect(paths).toContain(`files/conversations/${made.conversationId}/panel/${made.id}/1`);
  });
  it("is no conversation to any other request", async () => {
    const [id, from] = [shelfOf(space), await chat()];
    const item = make(from);
    const tries: [string, object][] = [
      ["conversations.open", { id }], ["conversations.send", { id, text: "hi" }], ["conversations.fork", { id }], ["conversations.delete", { id }], ["conversations.delete", { id, keepItems: true }], ["conversations.update", { id, title: "Mine" }],
      ["conversations.export", { id, format: "json" }], ["changes.list", { conversationId: id }], ["skills.stageDraft", { conversationId: id, path: "x" }], ["connectors.attachResource", { id: "x", uri: "x", conversationId: id }],
      ["panel.copyTo", { conversationId: from, id: item.id, to: { place: "chat", id } }],
    ];
    for (const [method, params] of tries) await expect(ada.raw(method, params), method).rejects.toMatchObject(missing);
    const upload = async (conversation: string) => { const { status, body } = await ada.http("POST", `/api/upload?conversation=${conversation}&name=a.txt`, "x"); return { status, body }; };
    expect(await upload(id)).toEqual(await upload("nothing"));
    expect((await upload(id)).body).toContain("no longer exists");
    expect(isShelf(space, id)).toBe(true);
  });
  // As a check of its own, because most of these requests need more that fits.
  it("is refused by every method that names a conversation, so that a new one is too", async () => {
    const id = shelfOf(space);
    const naming = Object.entries(methods).flatMap(([method, { params }]) => {
      const fields = Object.keys((params as { shape?: object }).shape ?? {});
      const field = method.startsWith("conversations.") && fields.includes("id") ? "id" : !method.startsWith("panel.") && fields.includes("conversationId") ? "conversationId" : undefined;
      return field ? [{ method, field }] : [];
    });
    expect(naming.length).toBeGreaterThan(30);
    for (const { method, field } of naming) expect(() => refuseShelf(space, method, { [field]: id }), method).toThrow("That conversation no longer exists.");
  });
});
