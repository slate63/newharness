import { existsSync, globSync, readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Services } from "../../../packages/core/src/server/services.ts";
import { snapshotsFeature } from "../../../packages/core/src/snapshots/feature.ts";
import { writeFolder } from "../../../packages/core/src/snapshots/objects.ts";
import { snapshotsOf } from "../../../packages/core/src/snapshots/service.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { createHarness } from "../../fixtures/harness.ts";

const bytes = (text: string) => Buffer.from(text);
const contentsIn = (folder: string) => globSync("**/objects/*/*", { cwd: folder }).map((path) => path.split("/").slice(-2).join("")).sort();
/** Makes everything stored so far two hours older. */
const later = (folder: string) => { for (const path of globSync("**/objects/*/*", { cwd: folder })) { const at = new Date(statSync(join(folder, path)).mtimeMs - 7_200_000); utimesSync(join(folder, path), at, at); } };
async function setUp() {
  const harness = await createHarness();
  const snapshots = snapshotsOf(harness);
  const checkpoint = (space: UserSpace, conversationId: string, eventId: string, snapshot: string) =>
    space.storeFor(conversationId).db.run("INSERT INTO checkpoints VALUES (?, ?, ?, ?)", eventId, conversationId, snapshot, new Date().toISOString());
  return { ...harness, snapshots, checkpoint, own: snapshots.of(harness.ada) };
}

describe("the store of a person", () => {
  it("is one for each running core", async () => {
    const [one, other] = [await createHarness(), await createHarness()];
    expect(snapshotsOf(one)).toBe(snapshotsOf(one));
    expect(snapshotsOf(one)).not.toBe(snapshotsOf(other));
  });
  it("is another folder for another person, who learns nothing of the first", async () => {
    const { ada, spaces, snapshots, own, create } = await setUp();
    const bob = spaces.get("bob");
    const hash = await own.put(bytes("Ada's"));
    expect(contentsIn(ada.folder)).toEqual([hash]);
    expect(await snapshots.of(bob).read(hash)).toBeUndefined();
    expect(await snapshots.of(bob).missing([hash])).toEqual([hash]);
    for (const incognito of [false, true]) expect(() => snapshots.of(bob, create({ incognito }).id)).toThrow("no longer exists");
    later(ada.folder);
    await snapshots.clean(bob);
    expect(contentsIn(ada.folder)).toEqual([hash]);
    snapshots.pin(ada, "w", "copy:1", hash);
    expect(snapshots.pinned(bob, "w", "copy:1")).toEqual([]);
    snapshots.unpin(bob, "w", "copy:1");
    expect(snapshots.pinned(ada, "w", "copy:1")).toEqual([hash]);
  });
  it("is the same for all their conversations that are kept", async () => {
    const { ada, snapshots, own, create } = await setUp();
    const hash = await snapshots.of(ada, create().id).put(bytes("one"));
    expect((await own.read(hash))?.toString()).toBe("one");
    expect(readdirSync(join(ada.folder, "snapshots"))).toContain("objects");
  });
  it("does not come back when the person is removed meanwhile", async () => {
    const { ada, spaces, own } = await setUp();
    const { folder } = ada;
    const put = own.put(bytes("late"));
    spaces.remove("ada");
    await expect(put).rejects.toMatchObject({ code: "not-found" });
    expect(existsSync(folder)).toBe(false);
  });
});

describe("pins", () => {
  it("are one row for each reason and content, and go together", async () => {
    const { ada, snapshots, own } = await setUp();
    const [a, b] = [await own.put(bytes("a")), await own.put(bytes("b"))];
    for (const hash of [a, b, a]) snapshots.pin(ada, "w", "copy:1", hash);
    snapshots.pin(ada, "w", "copy:2", a);
    snapshots.pin(ada, "v", "copy:1", a);
    expect(snapshots.pinned(ada, "w", "copy:1").sort()).toEqual([a, b].sort());
    snapshots.unpin(ada, "w", "copy:1");
    expect([snapshots.pinned(ada, "w", "copy:1"), snapshots.pinned(ada, "w", "copy:2"), snapshots.pinned(ada, "v", "copy:1")]).toEqual([[], [a], [a]]);
    expect(() => snapshots.pin(ada, "w", "copy:1", "../a")).toThrow("not the name of a content");
  });
});

describe("cleaning", () => {
  it("keeps what messages, pins and features name, with all that is below", async () => {
    const { ada, snapshots, own, create, checkpoint } = await setUp();
    const put = (text: string | Buffer) => own.put(Buffer.from(text as string));
    const inner = await put("inner");
    const top = await put(writeFolder([{ kind: "file", hash: inner, size: 5, name: "a" }]));
    const [message, kept, unnamed] = [await put("message"), await put("kept"), await put("unnamed")];
    const { id } = create();
    checkpoint(ada, id, "e1", message);
    // One of the older kind, which lies elsewhere.
    checkpoint(ada, id, "e2", "a".repeat(40));
    snapshots.pin(ada, "w", "copy:1", top);
    snapshots.keeps("workfiles", (space) => (space.id === "ada" ? [kept] : []));
    later(ada.folder);
    expect((await snapshots.clean(ada)).freed).toBeGreaterThan(0);
    expect(contentsIn(ada.folder)).toEqual([inner, top, message, kept].sort());
    expect(await own.read(unnamed)).toBeUndefined();
    snapshots.unpin(ada, "w", "copy:1");
    await snapshots.clean(ada);
    expect(contentsIn(ada.folder)).toEqual([message, kept].sort());
  });
  it.each([
    ["fails", () => { throw new Error("the list cannot be read"); }],
    ["holds something else than names", () => [null as unknown as string]],
    ["is only promised", () => Promise.resolve([]) as unknown as string[]],
  ])("removes nothing at all when a list %s", async (_, list) => {
    const { ada, snapshots, own, create } = await setUp();
    const { id } = create({ incognito: true });
    const hidden = snapshots.of(ada, id);
    const [hash, other] = [await own.put(bytes("unnamed")), await hidden.put(bytes("hidden"))];
    snapshots.keeps("workfiles", () => []);
    snapshots.keeps("copies", list);
    for (const folder of [ada.folder, ada.conversationFolder(id)]) later(folder);
    await expect(snapshots.clean(ada)).rejects.toThrow();
    expect([await own.missing([hash]), await hidden.missing([other])]).toEqual([[], []]);
  });
  it("removes nothing when a message names something that cannot be read", async () => {
    const { ada, snapshots, own, create, checkpoint } = await setUp();
    const hash = await own.put(bytes("unnamed"));
    checkpoint(ada, create().id, "e1", "half a na");
    later(ada.folder);
    await expect(snapshots.clean(ada)).rejects.toThrow("not the name of a content");
    expect(await own.missing([hash])).toEqual([]);
  });
  it("takes each feature's list once, so that none takes the place of another", async () => {
    const { snapshots } = await setUp();
    snapshots.keeps("copies", () => []);
    expect(() => snapshots.keeps("copies", () => [])).toThrow("copies");
  });
  it("is done every day for everyone, also when it fails for one", async () => {
    const { ada, spaces, snapshots } = await setUp();
    const bob = spaces.get("bob");
    const log: string[] = [];
    const feature = snapshotsFeature.create({ spaces, accounts: { users: () => [{ id: "ada" }, { id: "bob" }] }, config: { log: (line: string) => log.push(line) }, workspaceManager: { onDelete: () => {} } } as unknown as Services);
    for (const space of [ada, bob]) { await snapshots.of(space).put(bytes("unnamed")); later(space.folder); }
    snapshots.keeps("copies", (space) => { if (space.id === "ada") throw new Error("no list"); return []; });
    await feature.upkeep?.();
    expect([contentsIn(ada.folder).length, contentsIn(bob.folder).length]).toEqual([1, 0]);
    expect(log).toEqual(["Cleaning snapshots: no list"]);
  });
});

describe("an incognito conversation", () => {
  it("has a store of its own, which goes with it", async () => {
    const { ada, dir, snapshots, own, create } = await setUp();
    const { id } = create({ incognito: true });
    const store = snapshots.of(ada, id);
    const hash = await store.put(bytes("secret"));
    expect(contentsIn(ada.conversationFolder(id))).toEqual([hash]);
    expect(await own.read(hash)).toBeUndefined();
    expect(contentsIn(ada.folder)).toEqual([]);
    const late = store.put(bytes("late"));
    ada.deleteConversation(id);
    await expect(late).rejects.toMatchObject({ code: "not-found" });
    await expect(store.put(bytes("later still"))).rejects.toMatchObject({ code: "not-found" });
    expect(() => snapshots.of(ada, id)).toThrow("no longer exists");
    expect(globSync("**/objects/*/*", { cwd: dir })).toEqual([]);
    expect(globSync(`**/${id}*`, { cwd: dir })).toEqual([]);
  });
  it("is cleaned by what its own messages name, which the person's store knows nothing of", async () => {
    const { ada, snapshots, own, create, checkpoint } = await setUp();
    const { id } = create({ incognito: true });
    const store = snapshots.of(ada, id);
    const [named, unnamed] = [await store.put(bytes("named")), await store.put(bytes("unnamed"))];
    checkpoint(ada, id, "e1", named);
    await own.put(bytes("named"));
    for (const folder of [ada.folder, ada.conversationFolder(id)]) later(folder);
    await snapshots.clean(ada);
    expect(await store.missing([named, unnamed])).toEqual([unnamed]);
    expect(contentsIn(ada.folder)).toEqual([]);
  });
  it("can close while it is cleaned", async () => {
    const { ada, snapshots, create } = await setUp();
    const ids = [create({ incognito: true }).id, create({ incognito: true }).id];
    for (const id of ids) { await snapshots.of(ada, id).put(bytes(id)); later(ada.conversationFolder(id)); }
    const cleaning = snapshots.clean(ada);
    ada.deleteConversation(ids[1] as string);
    await expect(cleaning).resolves.toMatchObject({ freed: expect.any(Number) });
    expect(existsSync(ada.conversationFolder(ids[1] as string, true))).toBe(false);
  });
});
