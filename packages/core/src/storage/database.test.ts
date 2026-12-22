import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { ConversationStore } from "../conversation/store.ts";
import { DatabaseError, Store, waitForSignal } from "./database.ts";
import { fold, wordSet, wordsOf } from "./words.ts";

let next = 0;
const make = () => new Store({ kind: "embedded", folder: null, prefix: `d${process.pid}_${next++}_` });
const conversation = { kind: "chat", pinned: false, incognito: false, workspaceId: null, projectId: null, model: null, window: "chat", effort: "off", mode: "ask", instructions: "" } as never;

describe("waiting for an answer", () => {
  /** Wakes whoever waits again and again, as a wake that comes late does, and sets the flag only after a while, if at all. */
  const wakes = (setsAfter: number | null) => {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(`const { flag, setsAfter } = require("node:worker_threads").workerData;
      const start = performance.now();
      const again = setInterval(() => { if (setsAfter !== null && performance.now() - start > setsAfter) { Atomics.store(flag, 0, 1); clearInterval(again); } Atomics.notify(flag, 0); }, 1);`, { eval: true, workerData: { flag, setsAfter } });
    return { flag, worker };
  };
  it("goes on when it is woken before there is one", async () => {
    const { flag, worker } = wakes(150);
    waitForSignal(flag, 20_000);
    expect(Atomics.load(flag, 0)).toBe(1);
    await worker.terminate();
  });
  it("still ends when there never is one", async () => {
    const { flag, worker } = wakes(null);
    const start = performance.now();
    waitForSignal(flag, 300);
    expect(performance.now() - start).toBeGreaterThanOrEqual(295);
    expect(Atomics.load(flag, 0)).toBe(0);
    await worker.terminate();
  });
});

describe("the tables", () => {
  it("of one person are out of reach for another's statements", () => {
    const store = make();
    const [ada, eve] = [store.user("ada"), store.user("eve")];
    new ConversationStore(ada).create(conversation);
    expect(eve.all("SELECT id FROM conversations")).toEqual([]);
    expect(() => eve.all("SELECT id FROM users")).toThrow(DatabaseError);
    expect(ada.all("SELECT id FROM conversations")).toHaveLength(1);
  });
  it("go with the person", () => {
    const store = make();
    const id = new ConversationStore(store.user("ada")).create(conversation).id;
    store.removeUser("ada");
    expect(store.server.all("SELECT nspname FROM pg_namespace WHERE nspname LIKE ?", `d${process.pid}_${next - 1}_user%`)).toEqual([]);
    expect(new ConversationStore(store.user("ada")).has(id)).toBe(false);
  });
  it("undo a failed piece of work whole, across two people's tables, and then go on in the right ones", () => {
    const store = make();
    const [ada, eve] = [store.user("ada"), store.user("eve")];
    ada.run("INSERT INTO connector_choices VALUES (?, ?)", "kept", "ada");
    expect(() => ada.transaction(() => {
      ada.run("INSERT INTO connector_choices VALUES (?, ?)", "lost", "ada");
      eve.transaction(() => eve.run("INSERT INTO connector_choices VALUES (?, ?)", "lost", "eve"));
      throw new Error("no");
    })).toThrow("no");
    expect(ada.all("SELECT connector_id FROM connector_choices")).toEqual([{ connector_id: "kept" }]);
    expect(eve.all("SELECT connector_id FROM connector_choices")).toEqual([]);
  });
  it("take any text a person can send", () => {
    const db = make().user("ada");
    for (const [index, text] of ["a\0b", "\ud800 alone", "'; DROP TABLE conversations; --", "$1 ? \\", "👩‍🚀", "x".repeat(3_000_000)].entries()) {
      db.run("INSERT INTO connector_choices VALUES (?, ?)", String(index), text);
      expect(String(db.get("SELECT body FROM connector_choices WHERE connector_id = ?", String(index))?.body)).toHaveLength(text.length);
    }
  });
  it("keep numbers above 32 bits, and bytes", () => {
    const store = make();
    store.server.run("INSERT INTO sign_in_failures VALUES (?, ?, ?, ?)", "s", 1, 4_102_444_800_000, 0);
    expect(store.server.get("SELECT blocked_until FROM sign_in_failures")?.blocked_until).toBe(4_102_444_800_000);
    const db = store.user("ada");
    db.run("INSERT INTO memories VALUES ('m', 1, '', '', '', '', NULL, ?, '')", new Uint8Array([0, 255, 7]).subarray(1));
    expect(Array.from(db.get("SELECT embedding FROM memories")?.embedding as unknown as Uint8Array)).toEqual([255, 7]);
  });
  it("of an incognito conversation are in another engine, which ends with the last one", () => {
    const store = make();
    const [one, two] = [store.incognito("one"), store.incognito("two")];
    new ConversationStore(one).create(conversation);
    expect(new ConversationStore(two).all()).toEqual([]);
    expect(store.server.all("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'incognito%'")).toEqual([]);
    store.endIncognito("one");
    expect(new ConversationStore(two).all()).toEqual([]);
    store.endIncognito("two");
    expect(() => two.all("SELECT 1")).toThrow(/closed/);
    expect(new ConversationStore(store.incognito("three")).all()).toEqual([]);
    store.close();
  });
});

it("finds the newest end below a message, through branches", () => {
  const store = new ConversationStore(make().user("ada"));
  const { id } = store.create(conversation);
  const say = (text: string) => store.append(id, "user", { text, attachments: [] } as never).id;
  const [first, second] = [say("1"), say("2")];
  say("3");
  store.setHead(id, second);
  say("3b");
  const tip = say("4b");
  expect(store.tipBelow(id, first)).toBe(tip);
  expect(store.tipBelow(id, tip)).toBe(tip);
});

describe("search", () => {
  it("finds what people type, whatever they type", () => {
    const store = new ConversationStore(make().user("ada"));
    const { id } = store.create(conversation);
    const texts = ["Zürich trains run on time", "the café’s menu", "東京の天気は晴れです", "call parse_date(x) then stop", "it's 100% done & dusted", "a b c", "🚀 launch"];
    for (const text of texts) store.append(id, "user", { text, attachments: [] } as never);
    const found = (query: string) => store.search(query).map((hit) => hit.excerpt);
    for (const [query, index] of [["zurich", 0], ["ZÜRICH tra", 0], ["cafe", 1], ["天気は", 2], ["parse_date(", 3], ["date", 3], ["100% done", 4], ["it's", 4], ["🚀 la", 6]] as const) expect(found(query), query).toContain(texts[index]);
    for (const query of ["", " ", "'", "\\", "a & | !", ":*", "()", "\0", "nothing like it", "%"]) expect(() => found(query), JSON.stringify(query)).not.toThrow();
    expect(found("nothing like it")).toEqual([]);
  });
  it("takes a text with more different words than an index entry can hold", () => {
    const store = new ConversationStore(make().user("ada"));
    const { id } = store.create(conversation);
    store.append(id, "user", { text: Array.from({ length: 300_000 }, (_, index) => `w${index}`).join(" "), attachments: [] } as never);
    expect(store.search("w12").length).toBe(1);
    expect(store.search("w299999").length).toBe(1);
  });
  it("shows the part that matched, also where folding changes the length", () => {
    const store = new ConversationStore(make().user("ada"));
    const { id } = store.create(conversation);
    store.append(id, "user", { text: `${"가나다라 ".repeat(100)}바다에 갔다 ${"마바사 ".repeat(100)}`, attachments: [] } as never);
    expect(store.search("바다에")[0]?.excerpt).toContain("바다에 갔다");
  });
  it("cuts a word set to size", () => {
    expect(wordSet(wordsOf(fold("Two two TWÖ  three")))).toBe("two three");
    expect(Buffer.byteLength(wordSet(Array.from({ length: 200_000 }, (_, index) => `word${index}`)))).toBeLessThan(500_000);
  });
});
