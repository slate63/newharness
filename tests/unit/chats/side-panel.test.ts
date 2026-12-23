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
  it("tells the model, and brings the marks of the item into the chat with its text", async () => {
    const [from, to] = [await chat(), await chat()];
    const { panel } = server.core.services;
    const item = panel.create(space, from, page("from the web"), "user", { outside: true, webText: true });
    const { id } = panel.copy(space, { conversationId: from, id: item.id }, to);
    expect(holdsOutsideText(server.core.services, space, to)).toBe(false);
    await ada.call("panel.restore", { conversationId: to, id, version: 1 });
    expect(holdsOutsideText(server.core.services, space, to)).toBe(true);
    expect(space.conversation(to).webText).toBe(true);

    const own = await chat();
    const mine = panel.create(space, own, page("mine"), "user");
    await ada.call("panel.restore", { conversationId: own, id: mine.id, version: 1 });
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
  its.db.run("DELETE FROM schema_version WHERE version = 10");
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
