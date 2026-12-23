import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationStore } from "../../../packages/core/src/conversation/store.ts";
import { Database, Store } from "../../../packages/core/src/storage/database.ts";
import { newId } from "../../../packages/core/src/storage/ids.ts";

const conversation = { kind: "chat", pinned: false, incognito: false, projectId: null, workspaceId: null, model: null, window: null, effort: null, mode: "ask", instructions: "" } as unknown as Parameters<ConversationStore["create"]>[0];

describe("the branch of a conversation", () => {
  const stores: Store[] = [];
  const make = () => { const store = new Store({ kind: "embedded", folder: null, prefix: `${newId()}_` }); stores.push(store); return new ConversationStore(store.user("ada")); };
  afterEach(() => { vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); });
  const say = (store: ConversationStore, id: string, text: string) => store.append(id, "notice", { label: "made", text }).id;
  const texts = (store: ConversationStore, id: string, from?: string) => store.path(id, from).map((event) => (event.body as { text: string }).text);

  it("is read from the database once, and after that only what is new", () => {
    const store = make();
    const { id } = store.create(conversation);
    for (let i = 0; i < 30; i++) say(store, id, `n${i}`);
    expect(store.path(id)).toHaveLength(30);
    const rows = vi.spyOn(Database.prototype, "all");
    say(store, id, "n30");
    say(store, id, "n31");
    for (let i = 0; i < 5; i++) expect(texts(store, id)).toEqual(Array.from({ length: 32 }, (_, n) => `n${n}`));
    expect(rows).not.toHaveBeenCalled();
  });
  it("is right after going back, on a new branch, and on the old one again", () => {
    const store = make();
    const { id } = store.create(conversation);
    const [a, b, c] = ["a", "b", "c"].map((text) => say(store, id, text)) as [string, string, string];
    expect(texts(store, id)).toEqual(["a", "b", "c"]);
    expect(texts(store, id, b)).toEqual(["a", "b"]);
    store.setHead(id, a);
    expect(texts(store, id)).toEqual(["a"]);
    const d = say(store, id, "d");
    expect(texts(store, id)).toEqual(["a", "d"]);
    expect(texts(store, id, c)).toEqual(["a", "b", "c"]);
    expect(texts(store, id, d)).toEqual(["a", "d"]);
    store.setHead(id, null);
    expect(store.path(id)).toEqual([]);
  });
  it("forgets what was taken back, what was deleted, and never shows another conversation's", () => {
    const store = make();
    const [one, two] = [store.create(conversation).id, store.create(conversation).id];
    const first = say(store, one, "first");
    say(store, two, "other");
    expect(() => store.db.transaction(() => { say(store, one, "undone"); expect(texts(store, one)).toEqual(["first", "undone"]); throw new Error("taken back"); })).toThrow("taken back");
    expect(texts(store, one)).toEqual(["first"]);
    say(store, one, "second");
    expect(texts(store, one)).toEqual(["first", "second"]);
    expect(store.path(two, first)).toEqual([]);
    expect(texts(store, two)).toEqual(["other"]);
    store.delete(one);
    expect(store.path(one)).toEqual([]);
    expect(store.path(one, first)).toEqual([]);
  });
  it("cannot be changed by whoever reads it", () => {
    const store = make();
    const { id } = store.create(conversation);
    say(store, id, "as written");
    store.path(id).pop();
    const [body] = store.path(id).map((event) => event.body as { text: string });
    expect(() => { Object.assign(body as object, { text: "changed" }); }).toThrow(TypeError);
    expect(texts(store, id)).toEqual(["as written"]);
  });
});
