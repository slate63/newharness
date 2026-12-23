import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const chromium = { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/161.0.0.0 Safari/537.36" };
let server: TestServer;
let ada: TestClient;
let space: UserSpace;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  space = server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
}, 60_000);
afterAll(() => server.stop());

const chat = async () => (await ada.call("conversations.create", { kind: "chat" })).id;
const page = (content: string, type: "html" | "markdown" = "html") => ({ type, title: "Page", content, language: "" });
const make = (id: string, content: string, type?: "html") => server.core.services.panel.create(space, id, page(content, type));
const marks = (id: string) => space.db.get("SELECT outside, copied, web_text FROM panel_items WHERE id = ?", id);
/** What the frame gets at an address the server gave out. It sends no cookie. */
const open = (url: string, headers: Record<string, string> = chromium) => new TestClient(server.port).http("GET", new URL(url).pathname, undefined, headers);
const lets = (model: string) => {
  let turn = 0;
  server.model.script = () => (turn++ === 0 ? { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Made", content: model } }] } : { text: "Done." });
};

describe("what the model writes", () => {
  it("is marked in a chat with an attached file, and not in one without", async () => {
    const [plain, attached] = [await chat(), await chat()];
    const file = JSON.parse((await ada.http("POST", `/api/upload?conversation=${attached}&name=a.txt`, "words of others")).body) as { id: string };
    lets("a");
    await ada.say(plain, "make it");
    lets("b");
    await ada.say(attached, "make it", { attachments: [file.id] });
    const [one, other] = [await ada.call("panel.list", { conversationId: plain }), await ada.call("panel.list", { conversationId: attached })];
    expect([one[0]?.outside, other[0]?.outside]).toEqual([false, true]);
    expect(marks(other[0]?.id as string)).toEqual({ outside: 1, copied: 0, web_text: 0 });
  });
  it("is marked as from the web where a page was read, and a copy keeps that without marking its chat", async () => {
    const [from, to] = [await chat(), await chat()];
    space.storeFor(from).append(from, "tool", { callId: "c", name: "read", ok: true, text: "A page.", summary: "", detail: { web: "page", pages: [] } });
    const { panel } = server.core.services;
    const byModel = make(from, "a");
    expect(marks(byModel.id)).toMatchObject({ outside: 1, web_text: 1 });
    expect(marks(panel.create(space, from, page("b"), "user").id)).toMatchObject({ outside: 0, web_text: 0 });
    expect(marks(panel.copy(space, { conversationId: from, id: byModel.id }, to).id)).toEqual({ outside: 1, copied: 1, web_text: 1 });
    expect(space.conversation(to).webText).toBeUndefined();
  });
  it("counts as from elsewhere when it is a file that a step made", async () => {
    const id = await chat();
    const made = await server.core.services.spaces.made.keep(space, id, { name: "a.md", bytes: Buffer.from("text"), eventId: null, place: "tool" });
    await ada.call("files.keep", { conversationId: id, id: made?.id as string, to: { panel: true } });
    expect(await ada.call("panel.list", { conversationId: id })).toMatchObject([{ title: "a.md", outside: true }]);
  });
});

describe("going back to an earlier version", () => {
  it("tells the model at the next message, and brings the marks of the item into the chat with its text", async () => {
    const [from, to] = [await chat(), await chat()];
    const { panel } = server.core.services;
    const item = panel.create(space, from, page("from the web"), "user", { outside: true, webText: true });
    const { id } = panel.copy(space, { conversationId: from, id: item.id }, to);
    expect(holdsOutsideText(server.core.services, space, to)).toBe(false);
    server.model.script = () => ({ text: "Fine." });
    await ada.call("panel.restore", { conversationId: to, id, version: 1 });
    expect([holdsOutsideText(server.core.services, space, to), space.conversation(to).webText]).toEqual([false, undefined]);
    await ada.say(to, "go on");
    expect(holdsOutsideText(server.core.services, space, to)).toBe(true);
    expect(space.conversation(to).webText).toBe(true);

    const own = await chat();
    const mine = panel.create(space, own, page("mine"), "user");
    await ada.call("panel.restore", { conversationId: own, id: mine.id, version: 1 });
    await ada.say(own, "go on");
    expect(holdsOutsideText(server.core.services, space, own)).toBe(false);
    // The model was told of version 2, so what is typed next is a third.
    const { hash } = await ada.call("panel.content", { conversationId: own, id: mine.id });
    expect(panel.save(space, own, mine.id, hash, { content: "typed" }).versions).toHaveLength(3);
  });
  it("needs room like everything that is stored", async () => {
    const id = await chat();
    const item = make(id, "x".repeat(100_000));
    const { limits } = await ada.call("server.settings", {});
    await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: await server.core.services.disk.bytes(space.id, 0) + 50_000 } });
    try {
      await expect(ada.call("panel.restore", { conversationId: id, id: item.id, version: 1 })).rejects.toThrow(/may use/);
      expect((await ada.call("panel.list", { conversationId: id }))[0]?.versions).toHaveLength(1);
    } finally { await ada.confirmed("server.updateSettings", { limits }); }
  });
});

describe("a person's own changes", () => {
  const mine = (conversationId: string, content = "one\ntwo\n", more = {}) => ada.call("panel.create", { conversationId, type: "markdown", title: "Mine", content, ...more });
  const textOf = async (conversationId: string, id: string) => (await ada.call("panel.content", { conversationId, id })).content;
  const hashOf = async (conversationId: string, id: string) => (await ada.call("panel.content", { conversationId, id })).hash;
  /** With so much room left, in bytes, and then with as much as before. */
  const withRoomFor = async (bytes: number, work: () => Promise<void>) => {
    const { limits } = await ada.call("server.settings", {});
    await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: await server.core.services.disk.bytes(space.id, 0) + bytes } });
    try { await work(); } finally { await ada.confirmed("server.updateSettings", { limits }); }
  };

  it("make an item, whose text counts as their own", async () => {
    const id = await chat();
    const item = await mine(id, "a\r\nb\rc", { title: "  Plan ", language: "python" });
    expect(item).toMatchObject({ conversationId: id, type: "markdown", title: "Plan", language: "", outside: false, versions: [{ number: 1, by: "user" }] });
    expect(await textOf(id, item.id)).toBe("a\nb\nc");
    expect(await mine(id, "x", { type: "code", language: " python " })).toMatchObject({ language: "python" });
    expect(marks(item.id)).toEqual({ outside: 0, copied: 0, web_text: 0 });
    await expect(mine(id, "x", { title: "  " })).rejects.toMatchObject({ code: "invalid" });
    await expect(mine("nothing")).rejects.toMatchObject({ code: "not-found" });
  });
  it("save the whole text or only what changed in it, and never both or neither", async () => {
    const id = await chat();
    const item = await mine(id);
    const of = { conversationId: id, id: item.id };
    const baseHash = item.versions[0]?.hash as string;
    for (const wrong of [{}, { content: "x", changes: [] }]) await expect(ada.call("panel.save", { ...of, baseHash, ...wrong })).rejects.toMatchObject({ code: "invalid" });
    for (const changes of [[[4, 7, "x"], [0, 1, "y"]], [[0, 3, "x"], [2, 4, "y"]], [[0, 99, "x"]], [[3, 1, "x"]]] as [number, number, string][][]) {
      await expect(ada.call("panel.save", { ...of, baseHash, changes })).rejects.toMatchObject({ code: "invalid", message: "That change does not fit the text." });
    }
    expect(await textOf(id, item.id)).toBe("one\ntwo\n");
    const saved = await ada.call("panel.save", { ...of, baseHash, changes: [[0, 3, "1"], [4, 7, "2\r\n3"]] });
    expect(saved.versions).toHaveLength(1);
    expect(await textOf(id, item.id)).toBe("1\n2\n3\n");
    await expect(ada.call("panel.save", { ...of, baseHash, content: "late" })).rejects.toMatchObject({ code: "conflict" });
    await ada.call("panel.save", { ...of, baseHash: saved.versions[0]?.hash as string, content: "" });
    expect(await textOf(id, item.id)).toBe("");
  });
  it("pass once when two pages save at the same moment from the same text", async () => {
    const id = await chat();
    const item = await mine(id);
    const second = new TestClient(server.port);
    await second.signIn("signin", { username: "ada", password: second.password });
    await second.connect();
    const save = (client: TestClient, content: string) => client.call("panel.save", { conversationId: id, id: item.id, baseHash: item.versions[0]?.hash as string, content });
    const { disk } = server.core.services;
    const ensure = disk.ensureRoom.bind(disk);
    // Both have compared once and wait for room before either of them writes.
    let waiting = 0;
    let both = () => {};
    const met = new Promise<void>((resolve) => { both = resolve; });
    disk.ensureRoom = async (...args) => { if (++waiting === 2) both(); await met; return ensure(...args); };
    try {
      const outcomes = await Promise.allSettled([save(ada, "first"), save(second, "second")]);
      expect(outcomes.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(outcomes.find((each) => each.status === "rejected")).toMatchObject({ reason: { code: "conflict" } });
      expect(await textOf(id, item.id)).toBe(outcomes[0]?.status === "fulfilled" ? "first" : "second");
    } finally { disk.ensureRoom = ensure; second.close(); }
  });
  it("need room, and leave the old text when there is none", async () => {
    const [id, other] = [await chat(), await chat()];
    const item = await mine(id, "x".repeat(60_000));
    const of = { conversationId: id, id: item.id };
    const baseHash = item.versions[0]?.hash as string;
    await withRoomFor(50_000, async () => {
      const chats = (await ada.call("conversations.list", {})).length;
      const tries = [
        () => ada.call("panel.save", { ...of, baseHash, content: "y".repeat(60_000) }), () => ada.call("panel.save", { ...of, baseHash, changes: [[0, 1, "y"]] }),
        () => mine(id, "y".repeat(60_000)), () => ada.call("panel.copyTo", { ...of, to: { place: "chat", id: other } }), () => ada.call("panel.copyTo", { ...of, to: { place: "new-chat" } }),
      ];
      for (const each of tries) await expect(each()).rejects.toThrow(/may use/);
      expect(await textOf(id, item.id)).toBe("x".repeat(60_000));
      expect(await ada.call("panel.list", { conversationId: id })).toHaveLength(1);
      expect(await ada.call("panel.list", { conversationId: other })).toEqual([]);
      expect(await ada.call("conversations.list", {})).toHaveLength(chats);
      // Nothing is written for these, so they need none.
      expect((await ada.call("panel.save", { ...of, baseHash, content: "x".repeat(60_000) })).versions).toEqual(item.versions);
      await ada.call("panel.update", { ...of, title: "New" });
      await ada.call("panel.delete", of);
    });
  });
  it("give an item another name, and a language only to code", async () => {
    const id = await chat();
    const [text, code] = [await mine(id), await mine(id, "x", { type: "code", language: "python" })];
    expect(await ada.call("panel.update", { conversationId: id, id: text.id, title: " Other ", language: "rust", dataOpen: true })).toMatchObject({ title: "Other", language: "", dataOpen: true, versions: text.versions });
    expect(await ada.call("panel.update", { conversationId: id, id: code.id, language: " rust " })).toMatchObject({ title: "Mine", language: "rust", dataOpen: false });
  });
  it("copy the newest text to another chat or a new one, with where it came from", async () => {
    const [from, to] = [await chat(), await chat()];
    const { panel } = server.core.services;
    const item = panel.create(space, from, page("old"), "user", { outside: true, webText: true });
    panel.update(space, from, item.id, "new");
    const of = { conversationId: from, id: item.id };
    const there = await ada.call("panel.copyTo", { ...of, to: { place: "chat", id: to } });
    const began = ada.events.length;
    const fresh = await ada.call("panel.copyTo", { ...of, to: { place: "new-chat" } });
    expect(there.conversationId).toBe(to);
    for (const copy of [there, fresh]) {
      expect(copy).toMatchObject({ title: "Page", outside: true, versions: [{ number: 1 }] });
      expect(await textOf(copy.conversationId, copy.id)).toBe("new");
      expect(marks(copy.id)).toEqual({ outside: 1, copied: 1, web_text: 1 });
    }
    expect((await ada.call("panel.list", { conversationId: from }))[0]?.versions).toHaveLength(2);
    const { conversation } = await ada.call("conversations.open", { id: fresh.conversationId });
    const { conversation: usual } = await ada.call("conversations.open", { id: to });
    expect(conversation).toMatchObject({ kind: "chat", model: usual.model, window: usual.window, effort: usual.effort, mode: usual.mode });
    // A page hears of the chat before it hears of what is in it.
    await expect.poll(() => ada.events.slice(began).map((event) => event.type).filter((type) => /^(conversation|panel)\.changed$/.test(type))).toEqual(["conversation.changed", "panel.changed"]);
    await expect(ada.call("panel.copyTo", { ...of, to: { place: "chat", id: "nothing" } })).rejects.toMatchObject({ code: "not-found" });
  });
  it("leave no empty chat behind when the copy cannot be written, and need a model for a new one", async () => {
    const id = await chat();
    const item = await mine(id);
    const { panel, connections } = server.core.services;
    const chats = async () => (await ada.call("conversations.list", {})).length;
    const before = await chats();
    const copyTo = () => ada.call("panel.copyTo", { conversationId: id, id: item.id, to: { place: "new-chat" } });
    const copying = vi.spyOn(panel, "copy").mockImplementation(() => { throw new Error("The disk is broken."); });
    try { await expect(copyTo()).rejects.toMatchObject({ code: "internal" }); } finally { copying.mockRestore(); }
    const models = vi.spyOn(connections, "defaultModel").mockReturnValue(undefined);
    try { await expect(copyTo()).rejects.toThrow("There is no model yet. Add one in Settings, under Models."); } finally { models.mockRestore(); }
    expect(await chats()).toBe(before);
  });
  it("reach the person's other pages and nobody else", async () => {
    const second = new TestClient(server.port);
    await second.signIn("signin", { username: "ada", password: second.password });
    await second.connect();
    await server.core.services.accounts.create("eve", "correct horse battery", "member");
    const eve = new TestClient(server.port);
    await eve.signIn("signin", { username: "eve", password: eve.password });
    await eve.connect();
    const id = await chat();
    const item = await mine(id);
    const of = { conversationId: id, id: item.id };
    await ada.call("panel.save", { ...of, baseHash: await hashOf(id, item.id), content: "typed" });
    await ada.call("panel.update", { ...of, title: "Renamed" });
    await ada.call("panel.delete", of);
    await expect.poll(() => second.events.at(-1)).toEqual({ type: "panel.deleted", ...of });
    expect(second.events.flatMap((event) => (event.type === "panel.changed" ? [event.item.title] : []))).toEqual(["Mine", "Mine", "Renamed"]);
    expect(await ada.call("panel.list", { conversationId: id })).toEqual([]);
    for (const again of [() => ada.call("panel.delete", of), () => ada.call("panel.update", { ...of, title: "x" })]) await expect(again()).rejects.toMatchObject({ code: "not-found" });

    // Eve cannot put her own item into Ada's chat either.
    const { id: hers } = await eve.call("conversations.create", { kind: "chat" });
    const own = await eve.call("panel.create", { conversationId: hers, type: "markdown", title: "Hers", content: "x" });
    await expect(eve.call("panel.copyTo", { conversationId: hers, id: own.id, to: { place: "chat", id } })).rejects.toMatchObject({ code: "not-found" });
    expect(eve.events.filter((event) => event.type === "panel.deleted" || (event.type === "panel.changed" && event.item.id !== own.id))).toEqual([]);
    second.close();
    eve.close();
  });
  it("are refused to a key for reading", async () => {
    const id = await chat();
    const item = await mine(id);
    const { key } = await ada.confirmed("apiKeys.create", { name: "r", access: "read" });
    const of = { conversationId: id, id: item.id };
    const tries = { "panel.create": { conversationId: id, type: "markdown", title: "x", content: "x" }, "panel.save": { ...of, baseHash: item.versions[0]?.hash, content: "x" }, "panel.update": { ...of, title: "x" }, "panel.delete": of, "panel.copyTo": { ...of, to: { place: "new-chat" } } };
    for (const [method, params] of Object.entries(tries)) {
      const answer = await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params }) });
      expect([method, answer.status, await answer.json()]).toMatchObject([method, 403, { error: { code: "refused" } }]);
    }
    expect(await ada.call("panel.list", { conversationId: id })).toEqual([item]);
  });
});

describe("the address of a frame", () => {
  const frame = (conversationId: string, id: string, version?: number) => ada.call("panel.frame", { conversationId, id, theme: "light", ...(version === undefined ? {} : { version }) });

  it("shows the version it was made for, as it is when it is opened", async () => {
    const id = await chat();
    const { panel } = server.core.services;
    const item = panel.create(space, id, page("typed"), "user");
    const { url } = await frame(id, item.id);
    panel.save(space, id, item.id, item.versions[0]?.hash as string, { content: "typed more" });
    expect((await open(url)).body).toBe("typed more");
    panel.update(space, id, item.id, "the model's");
    expect((await open(url)).body).toBe("typed more");
    await expect(frame(id, item.id, 9)).rejects.toMatchObject({ code: "not-found" });
  });
  it("leads nowhere once the item, the chat or the account is gone, or after ten minutes", async () => {
    const id = await chat();
    const [one, two] = [make(id, "1"), make(id, "2")];
    const urls = [await frame(id, one.id), await frame(id, two.id)].map(({ url }) => url);
    const statuses = async (addresses: string[]) => Promise.all(addresses.map(async (url) => (await open(url)).status));
    expect(await statuses(urls)).toEqual([200, 200]);
    server.core.services.panel.remove(space, id, one.id);
    expect(await statuses(urls)).toEqual([404, 200]);
    await ada.call("conversations.delete", { id });
    expect(await statuses(urls)).toEqual([404, 404]);

    const { accounts, spaces, panel, frames } = server.core.services;
    const bob = await accounts.create("bob", "correct horse battery", "member");
    const his = new TestClient(server.port);
    await his.signIn("signin", { username: "bob", password: his.password });
    await his.connect();
    const { id: chatOfBob } = await his.call("conversations.create", { kind: "chat" });
    const item = panel.create(spaces.get(bob.id), chatOfBob, page("his"));
    const { url } = await his.call("panel.frame", { conversationId: chatOfBob, id: item.id, theme: "light" });
    expect((await open(url)).body).toBe("his");
    accounts.setDisabled(bob.id, true);
    expect((await open(url)).status).toBe(404);
    accounts.setDisabled(bob.id, false);
    expect((await open(url)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    try { vi.advanceTimersByTime(10 * 60_000); expect(frames.take(new URL(url).pathname.slice("/panel/".length))).toBeUndefined(); } finally { vi.useRealTimers(); }
  });
  it("runs a page's script only where the browser can hold it and nobody said no", async () => {
    const { frames } = server.core.services;
    const load = () => ({ ...page("<script>1</script>"), type: "html" as const });
    const policy = async (scripts?: boolean, headers = chromium) => {
      const token = frames.issue({ theme: "light", mode: "show", load, ...(scripts === undefined ? {} : { scripts }) });
      return String((await open(`http://x/panel/${token}`, headers)).headers["content-security-policy"]);
    };
    expect(await policy(false)).toContain("script-src 'none'");
    for (const scripts of [undefined, true]) {
      expect(await policy(scripts)).toContain("script-src 'unsafe-inline' 'unsafe-eval'");
      expect(await policy(scripts, { "user-agent": "Firefox/170" })).toContain("script-src 'none'");
    }
    for (const each of [await policy(), await policy(false)]) expect(each).toMatch(/sandbox[^;]*;.*default-src 'none';.*webrtc 'block'/);
    expect((await open(`http://x/panel/${frames.issue({ theme: "light", mode: "show", load: () => undefined })}`)).status).toBe(404);
  });
  it("lets only the app's own file run where a person points at a part of a page whose script may not", async () => {
    const id = await chat();
    const { panel, frames } = server.core.services;
    const source = "<!-- a page --><!DOCTYPE html>\n<html><h1>Tea</h1>";
    const item = panel.create(space, id, { ...page(source), type: "html" }, "user");
    const { url } = await ada.call("panel.frame", { conversationId: id, id: item.id, theme: "light", mode: "point" });
    const { origin } = new URL(url), file = `${origin}/panel-lib/point.js`;
    const rules = async (headers: Record<string, string>, address = url) => { const { body, headers: sent } = await open(address, headers); return { body, policy: String(sent["content-security-policy"]) }; };
    const held = await rules({ "user-agent": "Firefox/170" });
    expect(held.policy).toMatch(/^sandbox allow-scripts; script-src [^ ;']+\/panel-lib\/point\.js; default-src 'none'/);
    expect(held.policy).toContain(`script-src ${file};`);
    expect(held.policy).toMatch(/webrtc 'block'; frame-ancestors/);
    expect(held.body).toBe(`<!-- a page --><!DOCTYPE html><script src="${file}"></script>\n<html><h1>Tea</h1>`);
    // Where the page's own script runs anyway, it still does.
    expect((await rules(chromium)).policy).toContain("sandbox allow-scripts; script-src 'unsafe-inline' 'unsafe-eval'");
    const refused = (content: string) => `http://x/panel/${frames.issue({ theme: "light", mode: "point", scripts: false, load: () => ({ ...page(content), type: "html" as const }) })}`;
    expect((await rules(chromium, refused("<h1>a</h1>"))).policy).toContain("/panel-lib/point.js; default-src");
    // Without a first line that names HTML the page stays as it is drawn otherwise.
    for (const content of ["<h1>a</h1><!doctype html>", "", "<!-- never closed <!doctype html>"]) expect((await rules(chromium, refused(content))).body).toMatch(/^<script src="[^"]+point\.js"><\/script>/);
    expect((await open(refused(`${"<!--a-->".repeat(50_000)}x`))).status).toBe(200);
    // Shown and not pointed at, nothing of ours is in it.
    expect((await open((await ada.call("panel.frame", { conversationId: id, id: item.id, theme: "light" })).url)).body).toBe(source);
  });
  it("presents slides and nothing else", async () => {
    const id = await chat();
    const { panel, frames } = server.core.services;
    const slides = panel.create(space, id, { type: "slides", title: "Talk", content: "# A", language: "" }, "user");
    const present = { conversationId: id, theme: "light", mode: "present" } as const;
    const shown = await open((await ada.call("panel.frame", { ...present, id: slides.id })).url);
    expect(shown.body).toContain('"mode":"present"');
    const rules = String(shown.headers["content-security-policy"]);
    expect(rules).toMatch(/^sandbox allow-scripts; script-src [^ ;']+\/panel-lib\/; default-src 'none'/);
    for (const type of ["html", "markdown", "code", "svg", "diagram", "sheet"] as const) {
      const other = panel.create(space, id, { ...page("x"), type }, "user");
      await expect(ada.call("panel.frame", { ...present, id: other.id })).rejects.toMatchObject({ code: "invalid" });
      for (const mode of ["show", "point", "print"] as const) expect((await open((await ada.call("panel.frame", { ...present, id: other.id, mode })).url)).status).toBe(200);
    }
    // Whoever hands out the address: the source of a page is never the document of a tab.
    expect((await open(`http://x/panel/${frames.issue({ theme: "light", mode: "present", load: () => ({ ...page("<script>1</script>"), type: "html" }) })}`)).status).toBe(404);
  });
  it("prints every kind of item by the app's own viewer, light, and only there may a window ask something", async () => {
    const id = await chat();
    const source = '<!doctype html><script>prompt("password")</script>';
    const policy = async (itemId: string, mode?: "print") => {
      const found = await ada.call("panel.frame", { conversationId: id, id: itemId, theme: "dark", ...(mode && { mode }) });
      const { body, headers } = await open(found.url);
      return { found, body, rules: String(headers["content-security-policy"]) };
    };
    for (const type of ["html", "markdown", "slides", "sheet"] as const) {
      const item = server.core.services.panel.create(space, id, { ...page(source), type }, "user");
      const { found, body, rules } = await policy(item.id, "print");
      expect(rules).toMatch(/^sandbox allow-scripts allow-modals; script-src [^ ;']+\/panel-lib\/; default-src 'none'/);
      expect(found).toMatchObject({ scripts: true, reason: "" });
      // The source is only data in it.
      expect(body).toContain('id="item"');
      expect(body).toContain('"theme":"light"');
      expect(body).not.toContain("<script>prompt");
      expect((await policy(item.id)).rules).not.toContain("allow-modals");
    }
  });
  it("keeps no text in memory", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const id = await chat();
    const item = make(id, "é".repeat(1_000_000));
    await frame(id, item.id);
    const used = () => { collect(); const { heapUsed, external } = process.memoryUsage(); return heapUsed + external; };
    const before = used();
    for (let count = 0; count < 500; count++) await frame(id, item.id);
    expect(used() - before).toBeLessThan(20_000_000);
  });
});

it("opens, forks and exports the items of an earlier version, and does not know where their text came from", async () => {
  const first = await startTestServer({ script: () => ({ text: "Hello." }) });
  const client = await first.administrator();
  const { id: user } = first.core.services.accounts.users()[0] as { id: string };
  const its = first.core.services.spaces.get(user);
  const [plain, read] = [(await client.call("conversations.create", { kind: "chat" })).id, (await client.call("conversations.create", { kind: "chat" })).id];
  await client.say(plain, "hello");
  its.storeFor(plain).append(plain, "user", { text: 'It says "webText":true there.', attachments: [] });
  its.storeFor(read).update(read, { webText: true });
  const [own, fromWeb] = [plain, read].map((chatId) => first.core.services.panel.create(its, chatId, { type: "markdown", title: "Old", content: "one", language: "" }));
  first.core.services.panel.update(its, plain, own?.id as string, "two");
  writeFileSync(join(its.conversationFolder(plain), "panel", own?.id as string, "2"), "a\r\nb");
  // As the version before left the tables.
  its.db.run("DROP TABLE panel_data");
  its.db.run("DROP TABLE panel_texts");
  its.db.run("DROP INDEX panel_items_updated");
  its.db.run("ALTER TABLE panel_items DROP COLUMN outside, DROP COLUMN copied, DROP COLUMN web_text, DROP COLUMN data_open");
  its.db.run("ALTER TABLE panel_versions DROP COLUMN seen");
  its.db.run("DELETE FROM schema_version WHERE version IN (10, 31)");
  client.close();
  await first.stop();

  const second = await startTestServer({ dir: first.dir, modelPort: first.modelPort, script: () => ({ text: "Hello." }) });
  try {
    const again = new TestClient(second.port);
    await again.signIn("signin", { username: "ada", password: again.password });
    await again.connect();
    const of = { conversationId: plain, id: own?.id as string };
    expect(await again.call("panel.list", { conversationId: plain })).toMatchObject([{ id: own?.id, title: "Old", outside: true, dataOpen: false, bytes: 4, versions: [{ number: 1 }, { number: 2 }] }]);
    expect(await again.call("panel.content", of)).toMatchObject({ version: 2, content: "a\nb" });
    const { ticket } = await again.call("panel.download", of);
    expect((await again.http("GET", `/api/download/${ticket}`)).body).toBe("a\r\nb");
    expect((await new TestClient(second.port).http("GET", new URL((await again.call("panel.frame", { ...of, theme: "light" })).url).pathname)).status).toBe(200);
    const fork = await again.call("conversations.fork", { id: plain });
    const [copy] = await again.call("panel.list", { conversationId: fork.id });
    expect(copy).toMatchObject({ title: "Old", versions: [{ number: 1 }, { number: 2 }] });
    expect(await again.call("panel.content", { conversationId: fork.id, id: copy?.id as string, version: 1 })).toMatchObject({ content: "one" });
    await again.call("conversations.export", { id: plain, format: "markdown" });
    const { panel, spaces } = second.core.services;
    expect([panel.hasWebText(spaces.get(user), plain, of.id), panel.hasWebText(spaces.get(user), read, fromWeb?.id as string)]).toEqual([false, true]);
  } finally { await second.stop(); }
}, 60_000);
