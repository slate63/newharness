import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Params, Result } from "../../../packages/protocol/src/index.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { newId } from "../../../packages/core/src/storage/ids.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

type Entry = Result<"library.list">["entries"][number];
type Item = Extract<Entry, { kind: "item" }>;
let server: TestServer;
let ada: TestClient;
let space: UserSpace;
const spaceOf = (on: TestServer): UserSpace => on.core.services.spaces.get(on.core.services.accounts.users()[0]?.id as string);
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); space = spaceOf(server); }, 60_000);
afterAll(() => server.stop());

const chat = async (over: Partial<Params<"conversations.create">> = {}) => (await ada.call("conversations.create", { kind: "chat", ...over })).id;
const make = (conversationId: string, title: string, content: string, type: Params<"panel.create">["type"] = "markdown") => server.core.services.panel.create(space, conversationId, { type, title, content, language: "" });
const list = (params: Params<"library.list"> = {}) => ada.call("library.list", params);
const nameOf = (entry: Entry) => (entry.kind === "item" ? entry.item.title : entry.name);
const names = async (params: Params<"library.list"> = {}) => (await list(params)).entries.map(nameOf);
const idOf = (entry: Entry) => (entry.kind === "item" ? entry.item.id : entry.id);
const upload = async (path: string, text: string) => (JSON.parse((await ada.http("POST", path, text)).body) as { id: string }).id;
const attach = (conversationId: string, name: string) => upload(`/api/upload?conversation=${conversationId}&name=${encodeURIComponent(name)}`, `text of ${name}`);
const keep = (conversationId: string, name: string) => server.core.services.spaces.made.keep(space, conversationId, { name, bytes: Buffer.from(name), eventId: null, place: "tool" });
async function member(username: string): Promise<TestClient> {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const client = new TestClient(server.port);
  await client.signIn("invitation", { code, username, password: client.password });
  await client.connect();
  return client;
}
/** Every page after another. */
async function pages(params: Params<"library.list"> = {}): Promise<Entry[][]> {
  const found: Entry[][] = [];
  for (let after: string | null | undefined; after !== null;) { const page = await list({ ...params, ...(after ? { after } : {}) }); found.push(page.entries); after = page.next; }
  return found;
}

describe("the list of everything", () => {
  it("shows items and files of every kind, with where they belong", async () => {
    const project = await ada.call("projects.create", { name: "Trip" });
    const id = await chat({ projectId: project.id });
    await ada.call("conversations.update", { id, title: "Planning" });
    const item = make(id, "Where to", "The budget is 900 euros.");
    const drawing = make(id, "Map", "<svg></svg>", "svg");
    const attachment = await attach(id, "ticket.txt");
    const made = await keep(id, "plan.txt");
    const reference = await upload(`/api/project-file?project=${project.id}&name=guide.txt`, "a guide");
    const { entries, next } = await list({ projectId: project.id });
    expect(next).toBeNull();
    const of = (wanted: string) => entries.find((entry) => idOf(entry) === wanted);
    expect(entries).toHaveLength(5);
    expect(of(item.id)).toEqual({ kind: "item", item: await ada.call("panel.list", { conversationId: id }).then((all) => all.find((each) => each.id === item.id)), start: "The budget is 900 euros.", chat: "Planning", projectId: project.id, kept: false });
    expect((of(drawing.id) as Item).start).toBe("");
    const file = { kind: "file", mediaType: "text/plain", at: expect.any(String) as string, projectId: project.id };
    expect(of(attachment)).toEqual({ ...file, source: "attachment", id: attachment, name: "ticket.txt", bytes: 18, conversationId: id, chat: "Planning" });
    expect(of(made.id)).toEqual({ ...file, source: "made", id: made.id, name: "plan.txt", bytes: 8, at: made.changedAt, conversationId: id, chat: "Planning" });
    expect(of(reference)).toEqual({ ...file, source: "project", id: reference, name: "guide.txt", bytes: 7, conversationId: null, chat: "" });
    const { ticket } = await ada.call("library.attachment", { conversationId: id, id: attachment });
    expect((await ada.http("GET", `/api/download/${ticket}`)).body).toBe("text of ticket.txt");
    await expect(ada.call("library.attachment", { conversationId: id, id: item.id })).rejects.toMatchObject({ code: "not-found" });
  });

  it("gives entries of one moment once each over the pages, whatever they are", async () => {
    const project = await ada.call("projects.create", { name: "Same" });
    const id = await chat({ projectId: project.id });
    const moment = new Date("2026-05-04T10:20:30.400Z");
    const folder = join(space.conversationFolder(id), "scratch");
    mkdirSync(folder, { recursive: true });
    const expected: string[] = [];
    vi.useFakeTimers({ toFake: ["Date"], now: moment });
    try {
      for (let i = 0; i < 30; i++) {
        expected.push(make(id, `item ${i}`, "x").id);
        const own = { attachment: newId(), reference: newId() };
        space.conversations.saveAttachment(id, { id: own.attachment, name: `a${i}`, mediaType: "text/plain", bytes: 1, private: false, delivery: "text", note: "" });
        space.db.run("INSERT INTO project_files VALUES (?, ?, ?, 'text/plain', 1, 1, 'ready', '', '', ?)", own.reference, project.id, `p${i}`, moment.toISOString());
        expected.push(own.attachment, own.reference);
        writeFileSync(join(folder, `m${i}`), "x");
        utimesSync(join(folder, `m${i}`), moment, moment);
      }
      expected.push(...(await server.core.services.spaces.made.look(space, id)).map((file) => file.id));
    } finally { vi.useRealTimers(); }
    const found = await pages({ projectId: project.id });
    expect(found.map((page) => page.length)).toEqual([50, 50, 20]);
    expect(found.flat().map(idOf)).toEqual(expected.toSorted().reverse());
  });

  it("begins with what was changed last, and refuses a place it did not give", async () => {
    const id = await chat();
    const old = make(id, "old", "x");
    make(id, "new", "x");
    server.core.services.panel.update(space, id, old.id, "y");
    expect((await names({ kinds: ["markdown"] })).slice(0, 2)).toEqual(["old", "new"]);
    for (const after of ["", "x", "yesterday/abc", "2026-05-04T10:20:30.400Z/", "2026-05-04T10:20:30.400Z/' OR 1", "2026-99-04T10:20:30.400Z/abc"]) await expect(list({ after }), after).rejects.toMatchObject({ code: "invalid" });
  });

  it("goes on after a file whose time is far away", async () => {
    const project = await ada.call("projects.create", { name: "Far" });
    const id = await chat({ projectId: project.id });
    const ids = [await attach(id, "a.txt"), (await keep(id, "b.txt")).id, (await keep(id, "c.txt")).id];
    for (const [at, file] of [["+010000-01-01T00:00:00.000Z", ids[1]], ["1960-01-01T00:00:00.000Z", ids[2]]]) {
      space.db.run("UPDATE made_files SET changed_at = ? WHERE id = ?", at as string, file as string);
      expect((await list({ projectId: project.id, after: `${at}/${file}` })).entries.map(idOf), at).not.toContain(ids[0]);
    }
    expect((await list({ projectId: project.id })).entries.map(idOf).toSorted()).toEqual(ids.toSorted());
  });

  it("finds one item by its id, and nothing for the id of another person's or of an incognito chat's", async () => {
    const item = make(await chat(), "Alone", "x");
    expect(await list({ item: item.id })).toMatchObject({ entries: [{ kind: "item", item: { id: item.id }, kept: false }], next: null });
    expect((await list({ item: item.id, kinds: ["file"] })).entries).toEqual([]);
    const kept = await ada.call("panel.create", { type: "sheet", title: "Kept", content: "Name\n" });
    expect((await list({ item: kept.id })).entries).toMatchObject([{ kept: true }]);
    const secret = make(await chat({ incognito: true }), "Secret", "x");
    for (const id of [secret.id, "nothing"]) expect((await list({ item: id })).entries).toEqual([]);
    const bob = await member("bob");
    expect((await bob.call("library.list", { item: item.id })).entries).toEqual([]);
    bob.close();
  });

  it("can be narrowed to kinds and to a project", async () => {
    const project = await ada.call("projects.create", { name: "Narrow" });
    const [inside, outside] = [await chat({ projectId: project.id }), await chat()];
    make(inside, "narrow page", "x");
    make(inside, "narrow sheet", "Name\nx", "sheet");
    make(outside, "narrow elsewhere", "x");
    await attach(inside, "narrow.txt");
    const of = (params: Params<"library.list">) => names({ query: "narrow", ...params }).then((all) => all.toSorted());
    expect(await of({ projectId: project.id })).toEqual(["narrow page", "narrow sheet", "narrow.txt"]);
    expect(await of({ projectId: null })).toEqual(["narrow elsewhere"]);
    expect(await of({ kinds: ["sheet"] })).toEqual(["narrow sheet"]);
    expect(await of({ kinds: ["file", "sheet"] })).toEqual(["narrow sheet", "narrow.txt"]);
    await expect(list({ projectId: "nobodys" })).rejects.toMatchObject({ code: "not-found" });
  });

  it("leaves out files that are gone, however many there are before the next one", async () => {
    const project = await ada.call("projects.create", { name: "Gone" });
    const id = await chat({ projectId: project.id });
    const folder = join(space.conversationFolder(id), "scratch");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "stays.txt"), "x");
    utimesSync(join(folder, "stays.txt"), 1000, 1000);
    for (let i = 0; i < 120; i++) writeFileSync(join(folder, `g${i}.txt`), "x");
    await server.core.services.spaces.made.look(space, id);
    for (let i = 0; i < 120; i++) rmSync(join(folder, `g${i}.txt`));
    expect(await names({ projectId: project.id })).toEqual(["stays.txt"]);
    const workspace = await ada.call("workspaces.create", { kind: "scratch", name: "Away" });
    const agent = await chat({ kind: "agent", workspaceId: workspace.id, projectId: project.id });
    server.core.services.spaces.made.note(space, agent, "/workspace/made.txt");
    expect(await names({ projectId: project.id })).toEqual(["stays.txt"]);
    writeFileSync(join(server.core.services.workspaceManager.folder(space, workspace.id), "made.txt"), "x");
    expect(await names({ projectId: project.id })).toEqual(["made.txt", "stays.txt"]);
    // Its folder cannot be found any more.
    space.db.run("DELETE FROM workspaces WHERE id = ?", workspace.id);
    expect(await names({ projectId: project.id })).toEqual(["stays.txt"]);
  });

  it("holds nothing of a helper's own conversation", async () => {
    const id = await chat();
    const { kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title } = space.conversation(id);
    const helper = space.createConversation({ kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title, parentId: id }).id;
    make(helper, "wombat", "x");
    make(id, "wombat of the chat", 'It says "parentId":"x" and "shelf":true.');
    expect(await names({ query: "wombat" })).toEqual(["wombat of the chat"]);
  });

  it("says which items were kept", async () => {
    const id = await chat({ instructions: 'Say "shelf":true.' });
    make(id, "keepsake", "x");
    const kept = async () => (await list({ query: "keepsake" })).entries.map((entry) => entry.kind === "item" && entry.kept);
    expect(await kept()).toEqual([false]);
    space.conversations.update(id, { shelf: true } as object);
    expect(await kept()).toEqual([true]);
  });
});

describe("finding", () => {
  it("looks through titles, the newest text, and names of files", async () => {
    const id = await chat();
    const item = make(id, "Reise Übersicht", "Wir fahren nach Lisboâ im Mai.");
    await attach(id, "Lisboa Karte.TXT");
    expect(await names({ query: "lisboa" })).toEqual(["Lisboa Karte.TXT", "Reise Übersicht"]);
    expect(await names({ query: "LISBOA mai" })).toEqual(["Reise Übersicht"]);
    expect(await names({ query: "ubersi" })).toEqual(["Reise Übersicht"]);
    expect(await names({ query: "karte.txt" })).toEqual(["Lisboa Karte.TXT"]);
    // Inside a word, only when no text has the word itself.
    expect(await names({ query: "isbo" })).toEqual(["Lisboa Karte.TXT", "Reise Übersicht"]);
    expect(await names({ query: "zebrafish" })).toEqual([]);
    server.core.services.panel.update(space, id, item.id, "Wir bleiben hier.");
    expect(await names({ query: "lisboa" })).toEqual(["Lisboa Karte.TXT"]);
    expect((await list({ query: "bleiben" })).entries).toMatchObject([{ start: "Wir bleiben hier." }]);
  });

  it("keeps to one way of looking over all pages", async () => {
    const id = await chat();
    for (let i = 0; i < 51; i++) make(id, `quokka ${i}`, "x");
    make(id, "aquokka", "x");
    space.db.run("UPDATE panel_items SET updated_at = '2020-01-01T00:00:00.000Z' WHERE title = 'aquokka'");
    const found = await pages({ query: "quokka" });
    expect(found.map((page) => page.length)).toEqual([50, 1]);
    expect(found.flat().map(nameOf)).not.toContain("aquokka");
  });

  it("searches the first 200,000 characters and shows the first 200, with whole characters", async () => {
    const id = await chat();
    make(id, "Long", `${"🦊".repeat(300)} ${"a ".repeat(99_000)} numbat ${"b ".repeat(2000)} bilby`);
    expect(await names({ query: "numbat" })).toEqual(["Long"]);
    expect(await names({ query: "bilby" })).toEqual([]);
    expect((await list({ query: "numbat" })).entries).toMatchObject([{ start: "🦊".repeat(200) }]);
  });

  it("knows what a person typed ten seconds after the last save", async () => {
    const { panel } = server.core.services;
    const id = await chat();
    const item = make(id, "Typed", "before");
    const known = () => String(space.db.get("SELECT folded FROM panel_texts WHERE item_id = ?", item.id)?.folded);
    const save = (content: string) => panel.save(space, id, item.id, panel.content(space, id, item.id).hash, { content });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      save("one echidna");
      vi.advanceTimersByTime(9_000);
      save("two echidnas");
      vi.advanceTimersByTime(9_999);
      expect(known()).toContain("before");
      vi.advanceTimersByTime(1);
      expect(known()).toContain("two echidnas");
      // What the model writes is there at once, and nothing older comes after it.
      save("three");
      panel.update(space, id, item.id, "four");
      expect(known()).toContain("four");
      expect(vi.getTimerCount()).toBe(0);
      save("five");
      panel.remove(space, id, item.id);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
    expect(space.db.get("SELECT 1 AS one FROM panel_texts WHERE item_id = ?", item.id)).toBeUndefined();
  });
});

it("shows nothing of an incognito chat, and keeps nothing of it for the search", async () => {
  const id = await chat({ incognito: true });
  const item = make(id, "Pangolin", "pangolin text");
  server.core.services.panel.save(space, id, item.id, item.versions[0]?.hash as string, { content: "pangolin typed" });
  await attach(id, "pangolin.txt");
  await keep(id, "pangolin made.txt");
  await ada.call("conversations.fork", { id });
  const all = (await pages()).flat();
  expect(all.length).toBeGreaterThan(0);
  expect(JSON.stringify(all)).not.toMatch(/pangolin/i);
  expect(all.map((entry) => (entry.kind === "item" ? entry.item.conversationId : entry.conversationId))).not.toContain(id);
  expect(await names({ query: "pangolin" })).toEqual([]);
  // Not even waiting to be written: the index of the chat's own tables stays empty as well.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    server.core.services.panel.save(space, id, item.id, server.core.services.panel.content(space, id, item.id).hash, { content: "pangolin again" });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
  for (const db of [space.db, space.storeFor(id).db]) expect(db.all("SELECT folded FROM panel_texts WHERE folded LIKE '%pangolin%'")).toEqual([]);
});

it("answers quickly with 2,000 items", async () => {
  const id = await chat({ projectId: (await ada.call("projects.create", { name: "Many" })).id });
  const at = "2026-01-01T00:00:00.000Z";
  space.db.run("INSERT INTO panel_items (id, conversation_id, type, title, language, updated_at) SELECT 'many' || lpad(n::text, 18, '0'), ?::text, 'markdown', 'many ' || n, '', ?::text FROM generate_series(1, 2000) n", id, at);
  space.db.run("INSERT INTO panel_versions (item_id, number, at, made_by, hash) SELECT id, v, ?::text, 'model', repeat('0', 64) FROM panel_items, generate_series(1, 5) v WHERE title LIKE 'many %'", at);
  space.db.run("INSERT INTO panel_texts (item_id, start, folded, words) SELECT id, title, repeat(title || ' numbers ', 300), array_to_tsvector(ARRAY['many', 'numbers']) FROM panel_items WHERE title LIKE 'many %'");
  for (const query of [undefined, "many num"]) {
    const from = performance.now();
    expect((await list(query ? { query } : {})).entries).toHaveLength(50);
    expect(performance.now() - from).toBeLessThan(1000);
  }
  space.db.run("DELETE FROM panel_items WHERE title LIKE 'many %'");
}, 30_000);

it("finds items from before after a restart, and what was typed just before it", async () => {
  const first = await startTestServer();
  const client = await first.administrator();
  const { id } = await client.call("conversations.create", { kind: "chat" });
  const { panel } = first.core.services;
  const its = spaceOf(first);
  const items = Array.from({ length: 25 }, (_, i) => panel.create(its, id, { type: "markdown", title: `Old ${i}`, content: "numbat", language: "" }));
  its.db.run("DELETE FROM panel_texts");
  const typed = panel.create(its, id, { type: "markdown", title: "Typed", content: "before", language: "" });
  panel.save(its, id, typed.id, typed.versions[0]?.hash as string, { content: "wallaby" });
  // One whose text is lost does not hold up the others.
  rmSync(join(its.conversationFolder(id), "panel", items[0]?.id as string), { recursive: true });
  client.close();
  await first.stop();
  const second = await startTestServer({ dir: first.dir, modelPort: first.modelPort });
  try {
    const again = new TestClient(second.port);
    await again.signIn("signin", { username: "ada", password: again.password });
    await again.connect();
    const found = async (query: string) => (await again.call("library.list", { query })).entries.length;
    await expect.poll(() => found("numbat"), { timeout: 20_000 }).toBe(24);
    await expect.poll(() => found("wallaby"), { timeout: 20_000 }).toBe(1);
    expect(await found("before")).toBe(0);
    expect(await found("old")).toBe(25);
    expect(second.log.filter((line) => line.includes("items"))).toEqual([]);
  } finally { await second.stop(); }
}, 90_000);
