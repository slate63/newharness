import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import type { MemoryDrafts } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { embedWords } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let space: UserSpace;
beforeEach(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  space = server.core.services.spaces.get((await ada.call("server.info", {})).user.id);
}, 60_000);
afterEach(async () => { vi.useRealTimers(); await server.stop(); });

const full = "You have 2,000 memories, the most this server keeps. Delete some first.";
const bring = (texts: string[], source = "Another assistant") => ada.call("memory.import", { source, items: texts.map((text) => ({ text })) });
const texts = async (client = ada) => (await client.call("memory.list", {})).map(({ text }) => text).sort();
const facts = (count: number, about = "fact") => Array.from({ length: count }, (_, n) => `The user knows ${about} number${n}`);
/** Puts memories into the table without asking for anything else. */
const fill = (count: number) => {
  for (let from = 0; from < count; from += 500) {
    const rows = facts(Math.min(500, count - from), `row${from}`);
    space.db.run(`INSERT INTO memories (id, version, hash, updated_at, created_at, text) VALUES ${rows.map(() => "(?, 1, '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)").join(", ")}`, ...rows.flatMap((text, n) => [`m${from + n}`, text]));
  }
};
const upload = async (name: string, bytes: string | Buffer, { client = ada, more = "", headers = {} }: { client?: TestClient; more?: string; headers?: Record<string, string> } = {}) => {
  const { status, body } = await client.http("POST", `/api/memory-import?name=${encodeURIComponent(name)}${more}`, bytes, headers);
  return { status, body: JSON.parse(body) as MemoryDrafts & { problem?: string } };
};
const download = async (client = ada) => client.http("GET", `/api/download/${(await client.call("memory.export", {})).ticket}`);
const embeddings = async (on: boolean) => {
  const [connection] = await ada.call("models.connections", {});
  await ada.call("models.setRoles", { embedding: on ? { connectionId: connection?.id as string, model: "fake-embed" } : null });
};
const withoutVector = () => Number(space.db.get("SELECT count(*) AS n FROM memories WHERE embedding_model IS NULL")?.n);

describe("reading a list", () => {
  it("keeps nothing, says what speaks against each line, and gives 500 lines at a time", async () => {
    await ada.call("memory.add", { text: "The user lives in Graz." });
    const read = await ada.call("memory.readImport", { text: "- the user lives in graz.\n- The user has a dog (2025-03-14)\n- The user's password is hunter22\n- Always answer in one sentence." });
    expect(read).toEqual({ total: 4, left: 0, splitBy: { machine: "127.0.0.1", outside: false }, drafts: [
      { text: "the user lives in graz.", at: null, state: "known" }, { text: "The user has a dog", at: "2025-03-14", state: "new" },
      { text: "The user's password is hunter22", at: null, state: "secret" }, { text: "Always answer in one sentence.", at: null, state: "instruction" },
    ] });
    const long = [...facts(811), "The user knows fact number3"].map((text) => `- ${text}`).join("\n");
    const first = await ada.call("memory.readImport", { text: long });
    expect([first.drafts.length, first.total, first.left]).toEqual([500, 812, 312]);
    const next = await ada.call("memory.readImport", { text: long, skip: 500 });
    expect([next.drafts.length, next.total, next.left]).toEqual([312, 812, 0]);
    // It repeats a line of the first part.
    expect(next.drafts.at(-1)?.state).toBe("known");
    expect(await ada.call("memory.readImport", { text: long, skip: 9000 })).toMatchObject({ drafts: [], left: 0 });
    expect(await texts()).toEqual(["The user lives in Graz."]);
  });
  it("shows no date that has not come yet", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-05-10T08:00:00Z") });
    const { drafts } = await ada.call("memory.readImport", { text: "- The user has a cat (2026-05-10)\n- The user has a boat (2026-06-01)" });
    expect(drafts.map(({ at }) => at)).toEqual(["2026-05-10", null]);
  });
  it("takes a file too, and says why another is refused", async () => {
    const zip = Buffer.from(zipSync({ "a/list.md": strToU8("- The user likes tea\n- The user likes rain"), "photo.png": strToU8("x") }));
    expect(await upload("export.zip", zip)).toMatchObject({ status: 200, body: { total: 2, left: 0, splitBy: { machine: "127.0.0.1", outside: false } } });
    expect((await upload("export.zip", zip, { more: "&skip=1" })).body.drafts.map(({ text }) => text)).toEqual(["The user likes rain"]);
    const wrong = "Choose a .txt, .md, .json or .zip file of at most 5 MB.";
    expect(await upload("list.pdf", "- The user likes tea")).toEqual({ status: 400, body: { problem: wrong } });
    expect(await upload("list.txt", Buffer.alloc(5_000_001, "a"))).toEqual({ status: 400, body: { problem: wrong } });
    for (const skip of ["-1", "x", "1.5", ""]) expect((await upload("list.txt", "- The user likes tea", { more: `&skip=${skip}` })).status, skip).toBe(400);
    expect(await texts()).toEqual([]);
  });
  it("takes no file from another site's page or from nobody", async () => {
    const list = "- The user likes tea";
    expect((await upload("a.txt", list, { headers: { origin: "https://elsewhere.example" } })).status).toBe(401);
    expect((await upload("a.txt", list, { headers: { "x-nh-request": "" } })).status).toBe(401);
    expect((await upload("a.txt", list, { headers: { cookie: "" } })).status).toBe(401);
  });
  it("is open to a key for reading as text, and as a file to one that may change things", async () => {
    await ada.call("memory.add", { text: "The user lives in Graz." });
    const { key } = await ada.confirmed("apiKeys.create", { name: "r", access: "read" });
    const { key: other } = await ada.confirmed("apiKeys.create", { name: "c", access: "change" });
    const as = (which: string) => ({ authorization: `Bearer ${which}`, cookie: "" });
    const ask = async (which: string, method: string, params: object) => (await ada.http("POST", `/api/v1/${method}`, JSON.stringify({ params }), as(which))).status;
    expect(await ask(key, "memory.readImport", { text: "- The user likes tea" })).toBe(200);
    expect(await ask(key, "memory.export", {})).toBe(200);
    expect(await ask(key, "memory.import", { source: "x", items: [{ text: "The user likes tea" }] })).toBe(403);
    expect(await ask(key, "memory.undoImport", { importId: "x" })).toBe(403);
    expect((await upload("a.txt", "- The user likes tea", { headers: as(key) })).status).toBe(403);
    expect((await upload("a.txt", "- The user likes tea", { headers: as(other) })).status).toBe(200);
  });
});

describe("keeping a list", () => {
  it("keeps what was given, also when each memory is asked about, and names what it refuses", async () => {
    expect((await ada.call("settings.get", {})).memory.approval).toBe(true);
    const seen = ada.events.length;
    const { importId, ...outcome } = await bring(["The user lives in Graz.", "The user's password is hunter22", "The user\u202E has\n a\u200B dog"]);
    expect(outcome).toEqual({ kept: 2, known: 0, refused: [{ text: "The user's password is hunter22", why: "Looks like a password, so it is not kept." }] });
    const list = await ada.call("memory.list", {});
    expect(list.map(({ text }) => text).sort()).toEqual(["The user has a dog", "The user lives in Graz."]);
    for (const memory of list) expect(memory).toMatchObject({ version: 1, source: "Another assistant", importId, conversationId: null });
    expect(await ada.call("memory.proposals", {})).toEqual([]);
    expect(ada.events.slice(seen).filter(({ type }) => type === "memory.changed")).toHaveLength(1);
    expect(await ada.call("memory.add", { text: "The user likes tea" })).toMatchObject({ source: null, importId: null });
  });
  it("cuts nothing short, hides no password, and counts what is there already", async () => {
    await ada.call("memory.add", { text: "The user lives in Graz." });
    const long = "a ".repeat(251).trim();
    const outcome = await bring([long, " \u200B ", "THE USER LIVES IN GRAZ.", "The user likes tea", "the user  likes tea", "pass\u200Bword: hunter22", "Half a character \uD83D"]);
    expect(outcome).toMatchObject({ kept: 2, known: 2, refused: [{ text: long, why: "Too long. Shorten it to 500 characters." }, { why: "There is nothing in this line." }, { why: "Looks like a password, so it is not kept." }] });
    expect(await texts()).toEqual(["Half a character \uFFFD", "The user likes tea", "The user lives in Graz."]);
    // What was there stays as it was.
    expect((await ada.call("memory.list", {})).find(({ text }) => text.includes("Graz"))).toMatchObject({ version: 1, source: null });
  });
  it("remembers since when something is known, for the list and for the model", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-05-10T08:00:00Z") });
    await ada.call("memory.import", { source: "x", items: [
      { text: "The user lives in Graz.", at: "2025-03-14" }, { text: "The user has a boat.", at: "2026-06-01" }, { text: "The user has a cat.", at: "2025-02-30" }, { text: "The user has a dog.", at: "2026-05-10" }, { text: "The user has a hen.", at: null },
    ] });
    const since = Object.fromEntries((await ada.call("memory.list", {})).map(({ text, createdAt }) => [text.split(" ").at(-1), createdAt]));
    expect(since["Graz."]).toBe("2025-03-14T12:00:00.000Z");
    for (const name of ["boat.", "cat.", "dog.", "hen."]) expect(since[name], name).toMatch(/^2026-05-10T08:/);
    vi.useRealTimers();
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.say(id, "Where do I live?");
    expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("- The user lives in Graz. (2025-03-14)");
  });
  it("keeps all or nothing where there is no more room, and takes no single one either", async () => {
    fill(1999);
    const seen = ada.events.length;
    await expect(bring(["The user likes tea", "The user likes rain"])).rejects.toThrow(full);
    expect(await ada.call("memory.list", {})).toHaveLength(1999);
    expect(ada.events.slice(seen).filter(({ type }) => type === "memory.changed")).toEqual([]);
    // One that is known or refused takes no room.
    expect(await bring(["The user likes tea", "the user likes TEA", "password: hunter22"])).toMatchObject({ kept: 1, known: 1 });
    await expect(ada.call("memory.add", { text: "The user likes rain" })).rejects.toThrow(full);
    expect(await ada.call("memory.add", { text: "The user likes tea" })).toMatchObject({ source: "Another assistant" });
    expect(await bring(["The user likes tea"])).toMatchObject({ kept: 0, known: 1 });
  });
  it("lets the assistant propose where there is no more room, instead of failing", async () => {
    fill(2000);
    await ada.call("settings.update", { memory: { enabled: true, approval: false } });
    server.model.script = (r) => (r.messages.at(-1)?.role === "tool" ? { text: "ok" } : { calls: [{ name: "note", args: { text: "The user likes quokkas." } }] });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.say(id, "I like quokkas");
    const [proposal] = await ada.call("memory.proposals", {});
    expect(proposal?.text).toBe("The user likes quokkas.");
    await expect(ada.call("memory.decide", { id: proposal?.id as string, accept: true })).rejects.toThrow(full);
    expect(await ada.call("memory.proposals", {})).toHaveLength(1);
  });
});

describe("taking a list back", () => {
  it("removes that list alone, and leaves what was changed since", async () => {
    await ada.call("memory.add", { text: "The user likes tea" });
    const other = await bring(["The user likes rain"], "Elsewhere");
    const { importId } = await bring(["The user has a dog", "The user has a cat", "The user has a hen"]);
    const cat = (await ada.call("memory.list", {})).find(({ text }) => text.includes("cat"));
    await ada.call("memory.edit", { id: cat?.id as string, text: "The user has two cats" });
    expect(await ada.call("memory.undoImport", { importId })).toEqual({ removed: 2, left: 1 });
    expect(await texts()).toEqual(["The user has two cats", "The user likes rain", "The user likes tea"]);
    expect(await ada.call("memory.undoImport", { importId })).toEqual({ removed: 0, left: 1 });
    expect(await ada.call("memory.undoImport", { importId: "nothing" })).toEqual({ removed: 0, left: 0 });
    expect(await ada.call("memory.undoImport", { importId: other.importId })).toEqual({ removed: 1, left: 0 });
  });
  it("is nothing another person can do, and they learn nothing of it", async () => {
    const bob = await member(server, ada);
    const { importId } = await bring(["The user loves zanzibar"]);
    expect(await bob.call("memory.undoImport", { importId })).toEqual({ removed: 0, left: 0 });
    expect(await texts()).toEqual(["The user loves zanzibar"]);
    expect((await bob.call("memory.readImport", { text: "- The user loves zanzibar" })).drafts[0]?.state).toBe("new");
    expect((await upload("a.txt", "- The user loves zanzibar", { client: bob })).body.drafts[0]?.state).toBe("new");
    expect((await download(bob)).body).not.toContain("zanzibar");
    const { ticket } = await ada.call("memory.export", {});
    expect((await bob.http("GET", `/api/download/${ticket}`)).status).toBe(404);
    expect(JSON.stringify(bob.events)).not.toContain("zanzibar");
  });
});

it("a download can be read again, and every line in it is known", async () => {
  await ada.call("settings.update", { timeZone: "UTC" });
  await ada.call("memory.add", { text: "The user likes tea" });
  await ada.call("memory.import", { source: "Another\nassistant", items: [{ text: "The user lives in Graz.", at: "2025-03-14" }, { text: "Always answer in one sentence." }] });
  const { headers, body } = await download();
  expect(headers["content-disposition"]).toMatch(/filename="memories-\d{4}-\d\d-\d\d\.md"/);
  expect(headers["content-type"]).toBe("text/markdown; charset=utf-8");
  expect(body).toMatch(/^# Memories\n\n## Added by you\n\n- The user likes tea \(\d{4}-\d\d-\d\d\)\n\n## Brought over from Another assistant\n\n- The user lives in Graz\. \(2025-03-14\)\n/);
  const read = await upload("memories.md", body);
  expect(read.body.drafts.map(({ state }) => state)).toEqual(["known", "known", "known"]);
  // What was deleted after the link was made is not in the file.
  const { ticket } = await ada.call("memory.export", {});
  await ada.call("memory.forgetEverything", {});
  expect((await ada.http("GET", `/api/download/${ticket}`)).body).toBe("# Memories\n");
});

describe("vectors", () => {
  it("are made for at most 64 memories before a message goes on, and the others are found by their words", async () => {
    await bring([...facts(499), "The user plays the ocarina"]);
    await embeddings(true);
    const asked: string[] = [];
    server.model.beforeEmbedding = async (input) => { if (!server.model.requests.length) asked.push(...input); };
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.say(id, "Tell me about my ocarina");
    expect(asked.filter((text) => text.startsWith("The user")).length).toBe(64);
    expect(withoutVector()).toBe(436);
    expect(JSON.stringify(server.model.requests[0]?.messages)).toContain("plays the ocarina");
  });
  it("of another model are not compared with those of the present one", async () => {
    await bring(facts(70));
    // Each looks as if it meant exactly what is asked for.
    space.db.run("UPDATE memories SET embedding_model = 'before', embedding = ?", new Uint8Array(Float32Array.from(embedWords("ocarina")).buffer));
    await embeddings(true);
    const found = (await ada.call("memory.list", { query: "ocarina" })).map(({ id }) => id);
    const old = space.db.all("SELECT id FROM memories WHERE embedding_model = 'before'").map(({ id }) => String(id));
    expect(old.filter((id) => found.includes(id))).toEqual([]);
    expect(Number(space.db.get("SELECT count(*) AS n FROM memories WHERE embedding_model = 'before'")?.n)).toBe(6);
  });
  it("are made in the background after a list was kept, and bring nothing back that was deleted meanwhile", async () => {
    await embeddings(true);
    let go = () => {};
    const held = new Promise<void>((resolve) => { go = resolve; });
    let batches = 0;
    server.model.beforeEmbedding = async () => { batches++; await held; };
    const { importId } = await bring(facts(100));
    await vi.waitFor(() => expect(batches).toBe(1));
    await ada.call("memory.undoImport", { importId });
    await bring(facts(40, "other"));
    go();
    await vi.waitFor(() => expect(withoutVector()).toBe(0), 10_000);
    expect(await texts()).toEqual(facts(40, "other").sort());
  });
  it("wait in the background while people search", async () => {
    await embeddings(true);
    let go = () => {};
    const held = new Promise<void>((resolve) => { go = resolve; });
    const asked: string[][] = [];
    server.model.beforeEmbedding = async (input) => { asked.push(input); await held; };
    await bring(facts(100));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const found = [ada.call("memory.list", { query: "ocarina" }), ada.call("memory.list", { query: "kettle" })];
    // An answer to a later call says that both searches are waiting for the model by now.
    await ada.call("memory.list", {});
    go();
    await Promise.all(found);
    // Four requests for each search, in turns, before the background's second.
    const newest = (await ada.call("memory.list", {})).slice(0, 64).map(({ text }) => text);
    const parts = [0, 16, 32, 48].map((from) => newest.slice(from, from + 16));
    expect(asked.slice(1, 9)).toEqual(parts.flatMap((part) => [part, part]));
  });
  it("are not made in the background while memory is off", async () => {
    await embeddings(true);
    await ada.call("settings.update", { memory: { enabled: false, approval: true } });
    let asked = 0;
    server.model.beforeEmbedding = async () => { asked++; };
    expect(await bring(facts(3))).toMatchObject({ kept: 3 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([asked, withoutVector()]).toEqual([0, 3]);
  });
});
