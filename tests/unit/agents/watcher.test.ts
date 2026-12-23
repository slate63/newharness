import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserError } from "../../../packages/core/src/errors.ts";
import { privateMaterial } from "../../../packages/core/src/permissions/private-material.ts";
import { startsOf } from "../../../packages/core/src/starts/starts.ts";
import { type Looked, watcherOf } from "../../../packages/core/src/starts/watcher.ts";
import type { StartDraft } from "../../../packages/protocol/src/index.ts";
import { member, start as startServer } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { type FakeAnswer, FakeWeb } from "../../fixtures/fake-web.ts";

const minute = 60_000, hour = 60 * minute;
afterEach(() => { vi.useRealTimers(); });

const draft = (when: StartDraft["when"], change: Partial<StartDraft> = {}): StartDraft => ({
  name: "News", enabled: true, when, does: { kind: "chat", projectId: null, web: false }, prompt: "What is new?", model: null,
  ifStillGoing: "after", withLast: false, tellMe: "always", whenAsked: "refuse", tools: [], ...change,
});
const feed = (url = "http://news.example/feed", everyMinutes = 60): StartDraft["when"] => ({ kind: "feed", url, everyMinutes });
const rss = (...ids: string[]) => `<rss><channel>${ids.map((id) => `<item><guid>${id}</guid><title>Title ${id}</title></item>`).join("")}</channel></rss>`;

/** A whole server whose clock only the test moves. */
async function setUp(options: { web?: FakeWeb; env?: Record<string, string> } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-22T10:00:30Z") });
  const all = await startServer({ script: () => ({ text: "Rain." }), ...options });
  const { services } = all.server.core;
  const starts = startsOf(services), watcher = watcherOf(services);
  const spaceOf = async (client: TestClient) => services.spaces.get((await client.call("server.info", {})).user.id);
  const space = await spaceOf(all.ada);
  const told: string[] = [];
  const tell = services.engine.notices.tell.bind(services.engine.notices);
  services.engine.notices.tell = (to, notice) => { told.push(notice.state); tell(to, notice); };
  const nextLook = (id: string, of = space) => Number(of.db.get("SELECT next_at FROM start_state WHERE start_id = ?", id)?.next_at ?? 0);
  /** In minutes. While a test waits for something, its clock moves on a little. */
  const waits = (id: string) => Math.round((nextLook(id) - Date.now()) / minute);
  /** Lets the clock of the server look, and waits until everything that was due has been looked at. */
  const look = async (id: string, of = space) => {
    services.jobs.tick();
    await expect.poll(() => !starts.get(of, id).enabled || nextLook(id, of) > Date.now(), { timeout: 15_000 }).toBe(true);
  };
  return {
    ...all, services, starts, watcher, space, spaceOf, told, nextLook, waits, look,
    runs: (id: string, of = space) => starts.history(of, id),
    save: async (start: StartDraft, client = all.ada) => (await client.call("starts.save", { start })).id,
    later: async (id: string, ms: number) => { vi.setSystemTime(Date.now() + ms); await look(id); },
  };
}

describe("looking regularly", () => {
  /** In place of the real feeds. */
  async function pretend(answer: (state: unknown) => Partial<Looked> | Promise<Partial<Looked>>) {
    const t = await setUp();
    const states: unknown[] = [];
    t.watcher.register("feed", { host: ({ when }) => (when.kind === "feed" ? new URL(when.url).host : null), look: async (_space, _start, state) => { states.push(state); return { state: "s", private: false, news: [], ...await answer(state) }; } });
    return { ...t, states };
  }
  const one = (key: string) => ({ key, event: "New entry", title: `Title ${key}`, author: "", address: "", text: "" });

  it("starts nothing at first, one run for what is new, and none for what came before", async () => {
    let news = [one("a")];
    const t = await pretend(() => ({ news }));
    const id = await t.save(draft(feed()));
    await t.look(id);
    expect(t.runs(id)).toEqual([]);
    news = [one("b"), one("c")];
    await t.later(id, hour);
    expect(t.runs(id)).toHaveLength(1);
    expect(t.runs(id)[0]?.content).toContain("Title b");
    expect(t.runs(id)[0]?.content).toContain("Title c");
    await t.later(id, hour);
    expect(t.runs(id)).toHaveLength(1);
    expect(t.states).toEqual([null, "s", "s"]);
  });
  it("waits as long as it is asked to, and otherwise its own time", async () => {
    let waitMs = 0;
    const t = await pretend(() => ({ waitMs }));
    const id = await t.save(draft(feed(undefined, 15)));
    await t.look(id);
    expect(t.waits(id)).toBe(15);
    waitMs = 40 * minute;
    await t.later(id, 15 * minute);
    expect(t.waits(id)).toBe(40);
    vi.setSystemTime(Date.now() + 39 * minute);
    t.services.jobs.tick();
    expect(t.states).toHaveLength(2);
    await t.later(id, minute);
    expect(t.states).toHaveLength(3);
  });
  it("waits 1, 2, 4 times as long after failures and never above a day, and is switched off after the tenth", async () => {
    const t = await pretend(() => { throw new UserError("unavailable", "It cannot be reached."); });
    const id = await t.save(draft(feed()));
    const waits: number[] = [];
    for (let failure = 1; failure <= 9; failure++) {
      await t.look(id);
      waits.push(t.waits(id) / 60);
      expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "It cannot be reached." });
      vi.setSystemTime(t.nextLook(id));
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 24, 24, 24, 24]);
    expect(t.told).toEqual([]);
    await t.look(id);
    const problem = "News is switched off: It cannot be reached.";
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: false, problem });
    expect(t.told).toEqual([problem]);
  });
  it("counts failures only in a row, and saving begins anew", async () => {
    let fails = true;
    const t = await pretend(() => { if (fails) throw new UserError("unavailable", "Away."); return {}; });
    const id = await t.save(draft(feed()));
    await t.look(id);
    await t.later(id, hour);
    fails = false;
    await t.later(id, 2 * hour);
    expect(t.starts.get(t.space, id).problem).toBe("");
    fails = true;
    await t.later(id, hour);
    expect(t.waits(id)).toBe(60);
  });
  it("that is held starts nothing, counts no failure, shows why and goes on from where it was", async () => {
    let answer: Partial<Looked> = { state: "before" };
    const t = await pretend(() => answer);
    const id = await t.save(draft(feed()));
    await t.look(id);
    answer = { state: "other", held: "This account is switched off.", news: [one("x")] };
    for (let time = 0; time < 12; time++) await t.later(id, hour);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "This account is switched off." });
    expect(t.states.slice(1)).toEqual(Array.from({ length: 12 }, () => "before"));
    expect(t.runs(id)).toEqual([]);
    answer = { news: [one("x")] };
    await t.later(id, hour);
    expect(t.starts.get(t.space, id).problem).toBe("");
    expect(t.runs(id)).toHaveLength(1);
  });
  it("asks one thing at a time on each host, and two hosts at once", async () => {
    const waiting: (() => void)[] = [];
    const t = await pretend(() => new Promise((resolve) => { waiting.push(() => resolve({})); }));
    const ids: string[] = [];
    for (const host of ["a", "a", "b", "c"]) ids.push(await t.save(draft(feed(`http://${host}.example/feed`))));
    t.services.jobs.tick();
    t.services.jobs.tick();
    expect(waiting).toHaveLength(2);
    waiting[0]?.();
    await expect.poll(() => waiting.length).toBe(3);
    for (let next = 1; next < 4; next++) { await expect.poll(() => waiting.length).toBeGreaterThan(next); waiting[next]?.(); }
    await expect.poll(() => ids.every((id) => t.nextLook(id) > Date.now())).toBe(true);
    expect(waiting).toHaveLength(4);
  });
  it("forgets an answer when the start was switched off, changed or deleted meanwhile", async () => {
    let answer: (() => void) | undefined;
    const t = await pretend((state) => (state === null ? {} : new Promise((resolve) => { answer = () => resolve({ news: [one("a")] }); })));
    const id = await t.save(draft(feed()));
    await t.look(id);
    vi.setSystemTime(Date.now() + hour);
    t.services.jobs.tick();
    await expect.poll(() => answer).toBeDefined();
    await t.ada.call("starts.save", { id, start: draft(feed("http://other.example/feed")) });
    answer?.();
    await t.look(id);
    expect(t.states).toEqual([null, "s", null]);
    expect(t.runs(id)).toEqual([]);
  });
  it("begins with the present when it is switched on again", async () => {
    const t = await pretend(() => ({}));
    const id = await t.save(draft(feed()));
    await t.look(id);
    for (const enabled of [false, true]) await t.ada.call("starts.save", { id, start: draft(feed(), { enabled }) });
    await t.look(id);
    expect(t.states).toEqual([null, null]);
    await t.ada.call("starts.save", { id, start: draft(feed(), { name: "Other" }) });
    await t.later(id, hour);
    expect(t.states).toEqual([null, null, "s"]);
  });
});

describe("a feed", () => {
  async function site(first: FakeAnswer) {
    const web = new FakeWeb();
    let answer = first;
    web.site("news.example", () => answer);
    const t = await setUp({ web });
    return { ...t, web, asked: () => web.requests.filter(({ host }) => host === "news.example"), answers: (next: FakeAnswer) => { answer = next; } };
  }

  it("starts one run for a new entry, whose text is an attached file that is not private", async () => {
    const t = await site({ body: rss("a") });
    const id = await t.save(draft(feed()));
    await t.look(id);
    expect(t.runs(id)).toEqual([]);
    t.answers({ body: rss("b", "a") });
    await t.later(id, hour);
    await expect.poll(() => t.runs(id).map(({ state }) => state), { timeout: 10_000 }).toEqual(["finished"]);
    const [run] = t.runs(id);
    expect(run?.content).toContain("Title: Title b");
    expect(run?.content).not.toContain("Title a");
    const request = JSON.stringify(t.server.model.requests[0]?.messages);
    expect(request).toContain("what-started-this.md");
    expect(privateMaterial(t.services, t.space, run?.conversationId as string)).toEqual([]);
    await t.later(id, hour);
    expect(t.runs(id)).toHaveLength(1);
    await expect.poll(() => { t.services.writeLog(); return t.services.db.all("SELECT DISTINCT purpose FROM connection_log WHERE host = 'news.example'").map(({ purpose }) => purpose); }).toEqual(["feed"]);
  });
  it("in place of another one tells of its own entries, also when both count them the same way", async () => {
    const t = await site({ body: rss("1") });
    const id = await t.save(draft(feed()));
    await t.look(id);
    t.answers({ body: rss("2", "1") });
    await t.later(id, hour);
    expect(t.runs(id)).toHaveLength(1);
    t.answers({ body: rss("1") });
    await t.ada.call("starts.save", { id, start: draft(feed("http://news.example/other")) });
    await t.look(id);
    t.answers({ body: rss("2", "1") });
    await t.later(id, hour);
    expect(t.runs(id)).toHaveLength(2);
  });
  it("that has not changed is asked with its mark and starts nothing", async () => {
    const t = await site({ body: rss("a"), headers: { etag: '"1"', "last-modified": "Mon, 21 Dec 2026 10:00:00 GMT" } });
    const id = await t.save(draft(feed()));
    await t.look(id);
    t.answers({ status: 304 });
    await t.later(id, hour);
    await t.later(id, hour);
    expect(t.runs(id)).toEqual([]);
    expect(t.starts.get(t.space, id).problem).toBe("");
    expect(t.asked().map(({ headers }) => headers["if-none-match"])).toEqual([undefined, '"1"', '"1"']);
    expect(t.asked()[2]?.headers["if-modified-since"]).toBe("Mon, 21 Dec 2026 10:00:00 GMT");
  });
  it("gives what is over 20 new entries to the next runs", async () => {
    const t = await site({ body: rss("a"), headers: { etag: '"1"' } });
    const id = await t.save(draft(feed()));
    await t.look(id);
    t.answers({ body: rss(...Array.from({ length: 30 }, (_, index) => `n${30 - index}.`), "a"), headers: { etag: '"2"' } });
    await t.later(id, hour);
    await t.later(id, hour);
    // The mark would hide the ten that wait.
    expect(t.asked()[2]?.headers["if-none-match"]).toBeUndefined();
    const [second, first] = t.runs(id).map(({ content }) => content?.match(/n\d+\./g));
    expect(first).toEqual(Array.from({ length: 20 }, (_, index) => `n${index + 1}.`));
    expect(second).toEqual(Array.from({ length: 10 }, (_, index) => `n${index + 21}.`));
  });
  it.each([["600", 15], ["7200", 120]])("that asks to wait %s seconds is not asked before %i minutes, and that is no failure", async (seconds, minutes) => {
    const t = await site({ status: 503, headers: { "retry-after": seconds } });
    const id = await t.save(draft(feed(undefined, 15)));
    await t.look(id);
    expect(t.waits(id)).toBe(minutes);
    await t.later(id, minutes * minute);
    // A failure would wait longer the second time.
    expect(t.waits(id)).toBe(minutes);
    expect(t.starts.get(t.space, id).problem).toBe("news.example asks to wait.");
  });
  it("that is gone is switched off at once, the person is told once, and its host is closed", async () => {
    const t = await site({ body: rss("a") });
    const id = await t.save(draft(feed()));
    await t.look(id);
    expect(t.services.network.current().hosts.feed).toEqual(["news.example:80"]);
    t.answers({ status: 410 });
    await t.later(id, hour);
    await t.later(id, hour);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: false, problem: "News is switched off: This feed is gone." });
    expect(t.told).toEqual(["News is switched off: This feed is gone."]);
    expect(t.asked()).toHaveLength(2);
    expect(t.services.network.current().hosts.feed).toEqual([]);
  });
  it("is not followed to another site, and one that is too large is not read", async () => {
    const t = await site({ status: 301, headers: { location: "http://elsewhere.example/feed" } });
    t.web.site("elsewhere.example", () => ({ body: rss("a") }));
    const id = await t.save(draft(feed()));
    await t.look(id);
    expect(t.starts.get(t.space, id).problem).toBe("This feed has moved to http://elsewhere.example/feed. Enter that address if you trust it.");
    expect(t.web.requests.filter(({ host }) => host === "elsewhere.example")).toEqual([]);
    t.answers({ body: `<rss><!--${"x".repeat(2 * 1024 * 1024)}--></rss>` });
    await t.later(id, hour);
    expect(t.starts.get(t.space, id).problem).toBe("This feed is larger than 2 MB.");
  });
  it("at a private address is asked when it is listed, and otherwise neither saved nor let through by the network helper", async () => {
    const web = new FakeWeb();
    web.site("nas.lan", () => ({ body: rss("a") }), ["192.168.1.20"]);
    web.site("trap.example", () => ({ body: rss("a") }), ["192.168.1.21"]);
    const t = await setUp({ web });
    const words = "This address is in a private network. The administrator can allow it.";
    for (const url of ["http://nas.lan/feed", "http://trap.example/feed", "http://192.168.1.20/feed", "http://[::1]/feed"]) await expect(t.save(draft(feed(url))), url).rejects.toMatchObject({ code: "refused", message: words });
    const { allowedPrivate } = await t.ada.call("server.settings", {});
    await t.ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, "nas.lan:80"] });
    const id = await t.save(draft(feed("http://nas.lan/feed")));
    await t.look(id);
    expect(t.starts.get(t.space, id).problem).toBe("");
    expect(web.requests.filter(({ host }) => host === "nas.lan")).toHaveLength(1);
    await t.ada.confirmed("server.updateSettings", { allowedPrivate });
    await t.later(id, hour);
    expect(t.starts.get(t.space, id).problem).toBe(words);
    expect(web.requests.filter(({ host }) => host === "nas.lan")).toHaveLength(1);
  });
  it("has an address that this person may use", async () => {
    const t = await site({ body: rss("a") });
    const bob = await member(t.server, t.ada);
    await expect(t.save(draft(feed()), bob)).rejects.toThrow("news.example is not on the administrator's list of hosts.");
    for (const url of ["ftp://news.example/feed", "news", "http://me:secret@news.example/feed"]) await expect(t.save(draft(feed(url))), url).rejects.toMatchObject({ code: "invalid" });
    expect(t.asked()).toEqual([]);
  });
  it("is not asked while the server is offline, which is no failure", async () => {
    const t = await site({ body: rss("a") });
    const id = await t.save(draft(feed()));
    await t.ada.confirmed("server.updateSettings", { offline: true });
    await t.look(id);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "The server's offline mode is on." });
    expect(t.asked()).toEqual([]);
  });
  it("only tells the person, without a model, when they want that", async () => {
    const t = await site({ body: rss("a") });
    const id = await t.save(draft(feed(), { does: { kind: "tell" }, prompt: "" }));
    await t.look(id);
    t.answers({ body: rss("b", "a") });
    await t.later(id, hour);
    expect(t.told).toEqual(["Something new came in."]);
    expect(t.server.model.requests).toEqual([]);
  });
});

describe("files that change", () => {
  /** A folder of the server's machine, which others write to as well. */
  async function folder(pattern = "") {
    const root = mkdtempSync(join(tmpdir(), "nh-watched-"));
    mkdirSync(join(root, "papers"));
    let written = Date.parse("2026-12-01T00:00:00Z") / 1000;
    /** Another program writes, always at another time. */
    const put = (path: string, text = "x") => { const at = join(root, "papers", path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); written++; utimesSync(at, written, written); };
    put("old.txt");
    const t = await setUp({ env: { NH_OFFERED_DIR: root } });
    const offer = async (...clients: TestClient[]) => t.ada.confirmed("folders.save", { name: "papers", writable: true, people: await Promise.all(clients.map(async (client) => (await t.spaceOf(client)).id)) });
    const join_ = async (client: TestClient) => (await client.call("workspaces.create", { name: "Papers", kind: "offered", offered: "papers" })).id;
    await offer(t.ada);
    const workspaceId = await join_(t.ada);
    const when = { kind: "files", workspaceId, pattern, settleSeconds: 30 } as const;
    /** The assistant of this person writes a file there. */
    const assistantWrites = async (client: TestClient, workspace: string, path: string, text: string) => {
      const { id } = await client.confirmed("conversations.create", { kind: "agent", workspaceId: workspace, mode: "auto-run" });
      let calls = 0;
      t.server.model.script = () => (calls++ ? { text: "done" } : { calls: [{ name: "write", args: { path: `/workspace/${path}`, content: text } }] });
      await client.say(id, "go");
      t.server.model.script = () => ({ text: "Rain." });
    };
    return { ...t, root, papers: join(root, "papers"), put, offer, joins: join_, workspaceId, when, assistantWrites };
  }

  it("start one run when a file changed twice within 30 seconds, and what came in counts as private", async () => {
    const t = await folder();
    const id = await t.save(draft(t.when));
    await t.look(id);
    t.put("sub/bill.txt", "one");
    await t.later(id, minute);
    t.put("sub/bill.txt", "three");
    t.put("old.txt", "new");
    await t.later(id, minute);
    expect(t.runs(id)).toEqual([]);
    await t.later(id, minute);
    await expect.poll(() => t.runs(id).map(({ state }) => state), { timeout: 10_000 }).toEqual(["finished"]);
    const [run] = t.runs(id);
    expect(run?.content).toBe("Event: File changed\nTitle: old.txt\n\n---\n\nEvent: File added\nTitle: sub/bill.txt");
    expect(privateMaterial(t.services, t.space, run?.conversationId as string)).not.toEqual([]);
    await t.later(id, minute);
    await t.later(id, minute);
    expect(t.runs(id)).toHaveLength(1);
    rmSync(join(t.papers, "old.txt"));
    await t.later(id, minute);
    await t.later(id, minute);
    expect(t.runs(id)[0]?.content).toBe("Event: File deleted\nTitle: old.txt");
  });
  it("start nothing when they do not fit the pattern", async () => {
    const t = await folder("*.pdf");
    const id = await t.save(draft(t.when));
    await t.look(id);
    t.put("a.txt");
    t.put("deep/b.pdf");
    for (let time = 0; time < 2; time++) await t.later(id, minute);
    expect(t.runs(id).map(({ content }) => content)).toEqual(["Event: File added\nTitle: deep/b.pdf"]);
  });
  it("start nothing when the assistant wrote them, also that of another person, until somebody else changes them", async () => {
    const t = await folder();
    const bob = await member(t.server, t.ada);
    await t.offer(t.ada, bob);
    const his = await t.joins(bob);
    const id = await t.save(draft(t.when));
    await t.look(id);
    await t.assistantWrites(t.ada, t.workspaceId, "mine.txt", "from the assistant");
    await t.assistantWrites(bob, his, "his.txt", "from the assistant");
    for (let time = 0; time < 3; time++) await t.later(id, minute);
    expect(t.runs(id)).toEqual([]);
    t.put("mine.txt", "from a person");
    for (let time = 0; time < 2; time++) await t.later(id, minute);
    expect(t.runs(id).map(({ content }) => content)).toEqual(["Event: File changed\nTitle: mine.txt"]);
  });
  it("in a workspace that the server keeps, count when the person changed them, and not when a command did", async () => {
    const t = await folder();
    const workspace = await t.ada.call("workspaces.create", { name: "Own", kind: "scratch" });
    const id = await t.save(draft({ ...t.when, workspaceId: workspace.id }));
    await t.look(id);
    await t.assistantWrites(t.ada, workspace.id, "tool.txt", "x");
    writeFileSync(join(t.services.workspaceManager.folder(t.space, workspace.id), "command.txt"), "x");
    for (let time = 0; time < 3; time++) await t.later(id, minute);
    expect(t.runs(id)).toEqual([]);
    await t.ada.call("workspaces.saveFile", { id: workspace.id, path: "mine.txt", text: "x", base: null });
    for (let time = 0; time < 2; time++) await t.later(id, minute);
    expect(t.runs(id).map(({ content }) => content)).toEqual(["Event: File added\nTitle: mine.txt"]);
  });
  it("are not taken for deleted while the folder is away or not offered, and a deleted workspace ends it", async () => {
    const t = await folder();
    const id = await t.save(draft(t.when));
    await t.look(id);
    renameSync(t.papers, `${t.root}/away`);
    for (let time = 0; time < 12; time++) await t.later(id, minute);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "The folder is not there. Is it still mounted?" });
    renameSync(`${t.root}/away`, t.papers);
    await t.later(id, minute);
    expect(t.starts.get(t.space, id).problem).toBe("");
    expect(t.runs(id)).toEqual([]);
    await t.ada.confirmed("workspaces.delete", { id: t.workspaceId });
    await t.later(id, minute);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: false, problem: "News is switched off: Its workspace was deleted." });
  });
  it("are refused when there are too many, and in the workspace of another person", async () => {
    const t = await folder();
    const bob = await member(t.server, t.ada);
    await expect(t.save(draft(t.when), bob)).rejects.toMatchObject({ code: "not-found", message: "That workspace no longer exists." });
    mkdirSync(join(t.papers, "many"));
    for (let index = 0; index < 20_000; index++) writeFileSync(join(t.papers, "many", `${index}.log`), "");
    await expect(t.save(draft(t.when))).rejects.toThrow("That is too many files to watch. Choose a smaller pattern.");
    await t.save(draft({ ...t.when, pattern: "*.txt" }));
  });
});
