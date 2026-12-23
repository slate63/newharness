import { z } from "zod";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "../../fixtures/harness.ts";
import { Jobs } from "../../../packages/core/src/jobs/jobs.ts";
import { Starts } from "../../../packages/core/src/starts/starts.ts";
import { priority } from "../../../packages/core/src/models/queue.ts";
import type { AwayNotice, EndedRun, Notice, Notices } from "../../../packages/core/src/notices/notices.ts";
import { runEnded } from "../../../packages/core/src/notices/texts.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import type { PushedEvent } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Told = Extract<PushedEvent, { type: "notification" }>;
const told = (events: readonly PushedEvent[]): Told[] => events.filter((event) => event.type === "notification");
const gone = (events: readonly PushedEvent[]) => events.filter((event) => event.type === "notification.gone");
const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1000);

describe("who is told", () => {
  let h: Harness;
  let notices: Notices;
  let away: AwayNotice[];
  /** One connection of a browser. */
  const page = (sessionId: string, userId = "ada") => {
    const events: PushedEvent[] = [];
    const open = new Set<string>();
    const close = h.bus.add({ userId, sessionId, open, send: (event) => events.push(event) });
    return { events, close, use: (conversationId: string | null = null) => h.bus.looks(open, true, conversationId), leave: () => h.bus.looks(open, false, null) };
  };
  const notice = (conversationId: string | undefined, over: Partial<Notice> = {}): Notice => ({ kind: "question", ...(conversationId ? { conversationId } : {}), title: "Kitchen", state: "It has a question for you.", text: "Red or blue?", ...over });
  /** A conversation with a reply that took so many seconds. */
  const replied = (took: number, over: Partial<EndedRun> = {}, body: object = {}, of: { space?: UserSpace; id?: string; incognito?: boolean } = {}) => {
    const space = of.space ?? h.ada;
    const id = of.id ?? h.create({ title: "Kitchen", incognito: of.incognito ?? false }, space).id;
    const began = Date.now() - took * 1000;
    h.engine.append(space, id, "assistant", { text: "It is **done**.", reasoning: "", toolCalls: [], model: "m", finish: "stop", ...body } as never);
    notices.ended(space, { conversationId: id, began, stopped: false, quiet: false, job: false, limit: null, ...over });
    return id;
  };

  beforeEach(async () => {
    h = await createHarness();
    vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00Z") });
    notices = h.engine.notices;
    notices.connect({ engine: h.engine, spaces: h.spaces, config: { log: (line: string) => h.log.push(line) } as never });
    away = [];
    notices.onAway((_space, each) => { away.push(each); });
  });
  afterEach(() => { notices.close(); vi.useRealTimers(); h.spaces.close(); h.tables.close(); });

  it("tells every browser once, on the page used last, when nobody is at one", () => {
    // The harness has a connection of its own, in a session of its own.
    const [first, second, other] = [page("one"), page("one"), page("two")];
    first.use(); vi.setSystemTime(Date.now() + 1000); first.leave();
    vi.setSystemTime(Date.now() - 60_000); second.use(); second.leave();
    const { id } = h.create();
    notices.tell(h.ada, notice(id));
    const expected = { type: "notification", id: expect.any(String) as string, kind: "question", show: "notice", title: "Kitchen", body: "It has a question for you.", conversationId: id };
    expect([told(first.events), told(second.events), told(other.events), told(h.pushed)]).toEqual([[expected], [], [expected], [expected]]);
    expect(away).toEqual([{ id: told(first.events)[0]?.id, kind: "question", conversationId: id, title: "Kitchen", state: "It has a question for you.", text: "Red or blue?", private: false }]);
  });
  it("shows it in the page to somebody who is at another one, and in no browser", () => {
    const [here, there, elsewhere] = [page("one"), page("one"), page("two")];
    here.use(h.create().id);
    notices.tell(h.ada, notice(h.create().id));
    expect(told(here.events).map((event) => event.show)).toEqual(["toast"]);
    expect([...told(there.events), ...told(elsewhere.events), ...told(h.pushed), ...away]).toEqual([]);
  });
  it("tells nobody when one of the pages looks at the conversation", async () => {
    const [here, other] = [page("one"), page("two")];
    const { id } = h.create();
    here.use(id);
    other.use();
    notices.tell(h.ada, notice(id));
    await seconds(200);
    expect([...told(here.events), ...told(other.events), ...told(h.pushed), ...away]).toEqual([]);
  });
  it("counts a page whose connection closed as not in use", () => {
    const [closed, left] = [page("one"), page("two")];
    const { id } = h.create();
    closed.use(id);
    closed.close();
    notices.tell(h.ada, notice(id));
    expect(told(left.events).map((event) => event.show)).toEqual(["notice"]);
  });
  it("tells whoever is away when nobody looked for three minutes after it was shown in a page", async () => {
    const here = page("one");
    here.use();
    notices.tell(h.ada, notice(h.create().id));
    await seconds(179);
    expect(away).toEqual([]);
    await seconds(1);
    expect(away).toHaveLength(1);
    // The page is still in use, so its browser says no more.
    expect(told(here.events)).toHaveLength(1);
  });
  it("then tells the browsers too if no page is in use any more", async () => {
    const here = page("one");
    here.use();
    notices.tell(h.ada, notice(h.create().id));
    here.leave();
    await seconds(180);
    expect(told(here.events).map((event) => event.show)).toEqual(["toast", "notice"]);
    expect(new Set(told(here.events).map((event) => event.id))).toEqual(new Set([away[0]?.id]));
  });
  it("does not put an older one over a newer one", async () => {
    const here = page("one");
    here.use();
    const { id } = h.create();
    notices.tell(h.ada, notice(id));
    await seconds(60);
    here.leave();
    notices.tell(h.ada, notice(id, { kind: "approval", state: "It needs your decision." }));
    await seconds(200);
    expect(told(here.events).map((event) => [event.kind, event.show])).toEqual([["question", "toast"], ["approval", "notice"]]);
    expect(away.map((each) => each.kind)).toEqual(["approval", "question"]);
  });
  it("tells nobody more once somebody looked or answered, and takes it back on every page", async () => {
    const [here, other] = [page("one"), page("two")];
    here.use();
    const { id } = h.create();
    notices.tell(h.ada, notice(id));
    const noticeId = told(here.events)[0]?.id as string;
    expect(notices.isGone(noticeId)).toBe(false);
    await seconds(100);
    notices.seen(h.ada, id);
    expect(notices.isGone(noticeId)).toBe(true);
    for (const events of [here.events, other.events, h.pushed]) expect(gone(events)).toEqual([{ type: "notification.gone", conversationId: id }]);
    await seconds(200);
    expect(away).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tells of a reply two seconds after its end, if it took five or more", async () => {
    const { events } = page("one");
    replied(4.9);
    await seconds(3);
    expect(told(events)).toEqual([]);
    const id = replied(5);
    await seconds(1.9);
    expect(told(events)).toEqual([]);
    await seconds(0.1);
    expect(told(events)).toMatchObject([{ kind: "reply", title: "Kitchen", body: "The reply is ready.", conversationId: id }]);
  });
  it.each([["that the person stopped", { stopped: true }], ["that an API key began", { quiet: true }], ["of a job, which tells for itself", { job: true }]])("says nothing of a reply %s", async (_name, over) => {
    const { events } = page("one");
    replied(60, over);
    await seconds(3);
    expect([...told(events), ...away]).toEqual([]);
  });
  it("says nothing when somebody looks by then, or a new reply began or even ended", async () => {
    const here = page("one");
    here.use(replied(6));
    await seconds(3);
    here.leave();
    const again = replied(6);
    await seconds(1);
    replied(1, {}, {}, { id: again });
    await seconds(5);
    const running = vi.spyOn(h.engine, "isRunning").mockReturnValue(true);
    replied(6);
    await seconds(3);
    running.mockRestore();
    expect([...told(here.events), ...away]).toEqual([]);
  });
  it("tells of one reply of a conversation in thirty seconds, and of others as well", async () => {
    const { events } = page("one");
    const id = replied(6);
    await seconds(10);
    replied(6, {}, {}, { id });
    await seconds(3);
    expect(told(events)).toHaveLength(1);
    replied(6);
    await seconds(20);
    replied(6, {}, {}, { id });
    await seconds(3);
    expect(told(events)).toHaveLength(3);
  });
  it("does not count one that nobody was told of", async () => {
    const here = page("one");
    const { id } = h.create();
    here.use(id);
    notices.tell(h.ada, notice(id, { kind: "reply" }));
    here.leave();
    notices.tell(h.ada, notice(id, { kind: "reply" }));
    expect(told(here.events)).toHaveLength(1);
  });
  it("shows the beginning of the reply only to those who want it, in plain text of a limited length", async () => {
    const { events } = page("one");
    h.ada.updateSettings({ noticeText: true });
    replied(6);
    notices.tell(h.ada, notice(h.create().id, { title: `Kitchen\n${"x".repeat(200)}`, text: `Red\r\n\u0007or ${"y".repeat(300)}` }));
    notices.tell(h.ada, notice(h.create().id, { title: " ", text: "" }));
    await seconds(3);
    const [long, bare, reply] = told(events);
    expect(reply?.body).toBe("It is done.");
    expect([long?.title.length, long?.body.length, long?.title.startsWith("Kitchen xxx"), long?.body.startsWith("Red or yyy")]).toEqual([120, 200, true, true]);
    expect(bare).toMatchObject({ title: "New chat", body: "It has a question for you." });
  });
  it("gives nothing of a private conversation away", async () => {
    const { events } = page("one");
    h.ada.updateSettings({ noticeText: true });
    const id = replied(6, {}, { finish: "failed", problem: "The secret broke." }, { incognito: true });
    notices.tell(h.ada, notice(id, { title: "Secret" }));
    await seconds(3);
    expect(told(events).map(({ title, body }) => [title, body])).toEqual([["NewHarness", "A conversation needs you."], ["NewHarness", "A reply is ready."]]);
    expect(away.map(({ title, state, text, private: only }) => [title, state, text, only])).toEqual([["NewHarness", "A conversation needs you.", "", true], ["NewHarness", "A reply is ready.", "", true]]);
  });
  it("never tells one person of another", async () => {
    const bob = h.spaces.get("bob");
    const his = page("one", "bob");
    const hers = page("one");
    const id = replied(6, {}, {}, { space: bob });
    // She names his conversation: nothing is told, and nothing of his is taken back.
    notices.tell(h.ada, notice(id));
    await seconds(3);
    notices.seen(h.ada, id);
    expect([told(his.events).length, gone(his.events), hers.events]).toEqual([1, [], []]);
    expect(notices.isGone(told(his.events)[0]?.id as string)).toBe(false);
    expect(h.log).toEqual([]);
    his.use(id);
    expect([h.bus.looksAt("bob", id), h.bus.looksAt("ada", id), h.bus.inUse("ada")]).toEqual([true, false, []]);
  });
  it("tells nobody of a conversation or a person that is gone by then", async () => {
    const { events } = page("one");
    const his = page("one", "bob");
    const id = replied(6);
    const bob = h.spaces.get("bob");
    replied(6, {}, {}, { space: bob });
    page("three").use();
    const shown = h.create();
    notices.tell(h.ada, notice(shown.id));
    await seconds(1);
    h.ada.deleteConversation(id);
    h.ada.deleteConversation(shown.id);
    h.spaces.remove("bob");
    await seconds(300);
    expect([...told(events), ...told(his.events), ...away]).toEqual([]);
    expect(h.log).toEqual([]);
  });
  it("leaves no timer behind when it is closed, and says nothing afterwards", async () => {
    const here = page("one");
    here.use();
    replied(6);
    notices.tell(h.ada, notice(h.create().id));
    expect(vi.getTimerCount()).toBe(2);
    notices.close();
    expect(vi.getTimerCount()).toBe(0);
    replied(6);
    notices.tell(h.ada, notice(h.create().id));
    await seconds(300);
    expect([told(here.events).length, away.length]).toEqual([1, 0]);
  });
  it("logs a failure without the words of the notice, and asks the others all the same", async () => {
    const stop = notices.onAway(() => { throw new Error("broken"); });
    notices.onAway(() => Promise.reject(new Error("broken later")));
    let last = 0;
    notices.onAway(() => { last++; });
    notices.tell(h.ada, notice(h.create().id));
    await seconds(0);
    expect(last).toBe(1);
    expect(h.log.map((line) => /broken later|broken/.exec(line)?.[0])).toEqual(["broken", "broken later"]);
    expect(h.log.join()).not.toMatch(/Kitchen|Red/);
    stop();
    notices.tell(h.ada, notice(h.create().id));
    await seconds(0);
    expect(h.log).toHaveLength(3);
  });
  it("tells what belongs to no conversation", async () => {
    const { events } = page("one");
    notices.tell(h.ada, notice(undefined, { kind: "schedule", title: "Nightly", state: "It could not start: no model.", text: "" }));
    expect(told(events)).toEqual([{ type: "notification", id: expect.any(String) as string, kind: "schedule", show: "notice", title: "Nightly", body: "It could not start: no model." }]);
    expect(away).toHaveLength(1);
  });
});

describe("what a run says at its end", () => {
  const setUp = async (...given: Parameters<typeof createHarness>) => {
    const h = await createHarness(...given);
    const ended = vi.spyOn(h.engine.notices, "ended");
    return { h, runs: () => ended.mock.calls.map(([, run]) => run), end: () => { h.spaces.close(); h.tables.close(); } };
  };
  const words = { text: "go", attachments: [] };

  it("is told once it is over, with who began it and what it was", async () => {
    const { h, runs, end } = await setUp();
    const before = Date.now();
    const { id } = h.create();
    h.engine.notices.ended = ((original) => (space: UserSpace, run: EndedRun) => { expect(h.engine.isRunning(run.conversationId)).toBe(false); original.call(h.engine.notices, space, run); })(h.engine.notices.ended);
    await h.say(id, "go");
    await (await h.engine.send(h.ada, id, words, { quiet: true })).finished;
    await (await h.engine.send(h.ada, id, words, { level: priority.job })).finished;
    await h.engine.regenerate(h.ada, id, h.ada.conversations.path(id).findLast((event) => event.kind === "user")?.id as string, undefined, { quiet: true });
    await vi.waitFor(() => expect(runs()).toHaveLength(4));
    expect(runs()).toMatchObject([{ conversationId: id, stopped: false, quiet: false, job: false, limit: null }, { quiet: true, job: false }, { quiet: false, job: true }, { quiet: true, job: false }]);
    expect(runs()[0]?.began).toBeGreaterThanOrEqual(before);
    end();
  });
  it("is not told of a helper, whose words go to whoever asked for the help", async () => {
    const { h, runs, end } = await setUp();
    await (await h.engine.send(h.ada, h.create().id, words, { ask: () => Promise.reject(new Error("no")) })).finished;
    expect(runs()).toEqual([]);
    end();
  });
  it("says that the person stopped it, and when a number of steps did", async () => {
    const { h, runs, end } = await setUp((request) => (JSON.stringify(request.messages).includes("slowly") ? { text: "word ".repeat(200), delayMs: 10 } : { calls: [{ name: "nothing", args: { n: request.messages.length } }] }), { turnLimit: () => 2 });
    const slow = h.create();
    const sent = await h.engine.send(h.ada, slow.id, { text: "slowly", attachments: [] });
    await h.engine.stop(slow.id);
    await sent.finished;
    await h.say(h.create().id, "go");
    expect(runs()).toMatchObject([{ stopped: true, limit: null }, { stopped: false, limit: 2 }]);
    end();
  });
  it("counts as the person's once they send a message into it, and not when a key does", async () => {
    const { h, runs, end } = await setUp(() => ({ text: "word ".repeat(20), delayMs: 5 }));
    for (const quiet of [false, true]) {
      const { id } = h.create();
      const sent = await h.engine.send(h.ada, id, words, { quiet: true });
      await h.engine.deliver(h.ada, id, { text: "and this", attachments: [] }, { quiet });
      await sent.finished;
    }
    expect(runs().map((run) => run.quiet)).toEqual([false, true]);
    end();
  });
  it("says so too when the work stood still, and not when the disk was full", async () => {
    let step = 0;
    const same = defineTool({ name: "look", description: "", kinds: ["chat"], parameters: z.object({ n: z.number() }), run: async () => ({ text: "Nothing.", summary: "" }) });
    const still = await setUp(() => ({ calls: [{ name: "look", args: { n: step++ } }] }), { tools: () => [same] });
    await still.h.say(still.h.create().id, "go");
    expect(still.runs()).toMatchObject([{ limit: 90 }]);
    still.end();
    const full = await setUp(undefined, { heldBack: async () => "The disk is full." });
    const { id } = full.h.create();
    await full.h.say(id, "go");
    expect(full.runs()).toMatchObject([{ stopped: false, limit: null }]);
    expect(runEnded(full.h.ada.conversations.path(id), full.runs()[0]?.began ?? 0, null).state).toBe("The reply stopped: The disk is full.");
    full.end();
  });
});

describe("what jobs and schedules tell", () => {
  it("is every end but the person's own, and a start that failed", async () => {
    let at = Date.parse("2026-12-22T10:00:00Z");
    const h = await createHarness(() => ({ text: "**Painted** it.", ...(at > Date.parse("2026-12-22T10:30:00Z") ? { delayMs: 200 } : {}) }));
    const heard: Notice[] = [];
    h.engine.notices.tell = (_space, notice) => { heard.push(notice); };
    let workspace = true;
    const jobs = new Jobs({
      spaces: h.spaces, engine: h.engine, userIds: () => ["ada"], push: () => {}, log: (line) => h.log.push(line), clock: () => at,
      settings: () => ({ limits: { turns: 40, minutes: 240, runningJobs: 1 } }) as never, workspaceExists: () => workspace, place: () => ({ host: "fake:1", most: 1 }),
      createConversation: (space, input) => h.create({ kind: "agent", workspaceId: input.workspaceId, window: "agent", mode: input.mode }, space),
    });
    jobs.start();
    const make = () => jobs.create(h.ada, { kind: "agent", prompt: "paint", title: "Paint", workspaceId: "w", mode: "ask", limits: { minutes: 60 } });
    const done = make();
    await expect.poll(() => heard).toEqual([{ kind: "job", conversationId: done.conversationId, title: "Paint", state: "The job is finished.", text: "Painted it." }]);
    at += 3_600_000;
    const slow = make();
    await expect.poll(() => h.model.working.length).toBe(1);
    at += 3_601_000;
    jobs.tick();
    await expect.poll(() => heard.slice(1)).toEqual([{ kind: "job", conversationId: slow.conversationId, title: "Paint", state: "The job failed: Stopped at its time limit of 60 minutes. Resume it to go on.", text: "" }]);
    const own = make();
    await expect.poll(() => h.model.working.length).toBe(1);
    await jobs.cancel(h.ada, own.id);
    const starts = new Starts({ jobs, engine: h.engine, push: () => {}, log: (line) => h.log.push(line), clock: () => at, settings: () => ({ limits: { turns: 40, minutes: 240 } }) as never, workspaceExists: () => workspace, projectExists: () => true, attach: () => Promise.reject(new Error("Nothing came from outside.")) });
    jobs.starter = starts;
    starts.saveSchedule(h.ada, { name: "Nightly", prompt: "x", workspaceId: "w", mode: "ask", enabled: true, cron: "* * * * *", timeZone: "UTC" });
    workspace = false;
    at += 61_000;
    jobs.tick();
    expect(heard.slice(2)).toEqual([{ kind: "schedule", title: "Nightly", state: expect.stringMatching(/^It could not start: ./) as string, text: "" }]);
    jobs.close();
    await h.engine.stopAll();
  });
});

describe("on the whole server", () => {
  let server: TestServer;
  let ada: TestClient;
  let second: TestClient;
  let other: TestClient;
  beforeAll(async () => {
    server = await startTestServer({ env: { NH_JOB_TURNS: "40" } });
    ada = await server.administrator();
    second = new TestClient(server.port);
    second.cookie = ada.cookie;
    await second.connect();
    other = new TestClient(server.port);
    await other.signIn("signin", { username: "ada", password: ada.password });
    await other.connect();
  }, 60_000);
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    for (const client of [ada, second, other]) { await client.call("presence.set", { looking: false, conversationId: null }); client.events.length = 0; }
  });
  afterEach(() => { vi.useRealTimers(); });
  afterAll(async () => { for (const client of [ada, second, other]) client.close(); await server.stop(); });
  /** A model that needs six seconds by the clock, which nobody has to wait for. */
  const slowly = (reply: ReturnType<TestServer["model"]["script"]>) => () => { vi.setSystemTime(Date.now() + 6000); return reply; };
  const key = async () => (await ada.confirmed("apiKeys.create", { name: "k", access: "change" })).key;
  const byKey = (secret: string, method: string, params: object) => fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify({ params }) });

  it("tells each browser of a reply that failed, until one page looks", async () => {
    server.model.script = slowly({ error: { status: 400, message: "No." } });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await second.call("presence.set", { looking: true, conversationId: null });
    await second.call("presence.set", { looking: false, conversationId: null });
    await ada.call("conversations.send", { id, text: "hi" });
    await expect.poll(() => [ada, second, other].map((client) => told(client.events).length), { timeout: 10_000 }).toEqual([0, 1, 1]);
    expect(told(other.events)[0]).toMatchObject({ kind: "reply", show: "notice", conversationId: id, title: "New chat", body: expect.stringMatching(/^The reply stopped: The model backend refused the request/) as string });
    await ada.call("presence.set", { looking: true, conversationId: id });
    for (const client of [ada, second, other]) await expect.poll(() => gone(client.events)).toEqual([{ type: "notification.gone", conversationId: id }]);
    expect(server.core.services.engine.notices.isGone(told(other.events)[0]?.id as string)).toBe(true);
  });
  it("says nothing of what an API key began, a reply it asked for again, a plan it approved or a pause it ended", async () => {
    server.model.script = slowly({ text: "Done." });
    const secret = await key();
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const chat = await ada.call("conversations.create", { kind: "chat" });
    const plan = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "plan" });
    expect((await byKey(secret, "conversations.send", { id: chat.id, text: "hi" })).status).toBe(200);
    expect((await byKey(secret, "conversations.approvePlan", { id: plan.id, mode: "ask" })).status).toBe(200);
    const paused = await ada.call("conversations.create", { kind: "chat" });
    const { engine, spaces, accounts } = server.core.services;
    const space = spaces.get(accounts.users()[0]?.id as string);
    engine.append(space, paused.id, "user", { text: "go", attachments: [] });
    engine.append(space, paused.id, "assistant", { text: "", reasoning: "", toolCalls: [], model: "m", finish: "stopped", problem: "Paused after 40 steps." });
    expect((await byKey(secret, "conversations.goOn", { id: paused.id })).status).toBe(200);
    const again = await ada.call("conversations.create", { kind: "chat" });
    const asked = engine.append(space, again.id, "user", { text: "go", attachments: [] });
    engine.append(space, again.id, "assistant", { text: "Done.", reasoning: "", toolCalls: [], model: "m", finish: "stop" });
    expect((await byKey(secret, "conversations.regenerate", { id: again.id, eventId: asked.id })).status).toBe(200);
    for (const { id } of [chat, plan, paused, again]) await ada.settled(id);
    await new Promise((done) => setTimeout(done, 2500));
    expect([ada, second, other].flatMap((client) => told(client.events))).toEqual([]);
  });
  it("says when work was paused after a number of steps", async () => {
    const { limits } = await ada.call("server.settings", {});
    expect(limits.turns).toBe(40);
    let step = 0;
    // Each step brings something new, so that only the number of them ends it.
    server.model.script = () => { vi.setSystemTime(Date.now() + 1000); step++; return { calls: [{ name: "todo", args: { items: [{ text: `step ${step}`, state: "doing" }] } }] }; };
    const workspace = await ada.call("workspaces.create", { name: "w2", kind: "scratch" });
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id });
    await ada.say(id, "go");
    await expect.poll(() => told(ada.events).concat(told(second.events)), { timeout: 10_000 }).toMatchObject([{ body: "Paused after 40 steps. Open it to go on.", conversationId: id }]);
  });
  it("tells of a question at once, and not when the answer came", async () => {
    server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Red or blue?" } }] });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    // It has the conversation open, but nobody looks at it there.
    await ada.call("conversations.open", { id });
    await ada.call("conversations.send", { id, text: "paint" });
    await expect.poll(() => told(other.events)).toMatchObject([{ kind: "question", title: "New chat", body: "It has a question for you." }]);
    const request = (await ada.call("conversations.open", { id })).pending[0];
    await ada.call("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "question", text: "Red" } });
    await expect.poll(() => gone(other.events)).toHaveLength(1);
    await ada.settled(id);
  });
  it("tells once of a question that a job has, also those who are away, until it is answered", async () => {
    server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Red or blue?" } }] });
    const { notices } = server.core.services.engine;
    const away: AwayNotice[] = [];
    const stop = notices.onAway((_space, each) => { away.push(each); });
    const workspace = await ada.call("workspaces.create", { name: "w3", kind: "scratch" });
    const { conversationId } = await ada.call("jobs.create", { prompt: "paint it", title: "Paint", workspaceId: workspace.id, mode: "ask" });
    await expect.poll(() => told(other.events)).toMatchObject([{ kind: "question", title: "Paint", body: "It has a question for you.", conversationId }]);
    expect(away).toMatchObject([{ kind: "question", title: "Paint", conversationId, private: false }]);
    const request = (await ada.call("conversations.open", { id: conversationId })).pending[0];
    await ada.call("conversations.answer", { id: conversationId, requestId: request?.id as string, answer: { kind: "question", text: "Red" } });
    expect(notices.isGone(away[0]?.id as string)).toBe(true);
    await expect.poll(() => away.map((each) => each.state)).toEqual(["It has a question for you.", "The job is finished."]);
    stop();
  });
  it("takes no word on who is looking from a key, nor about a conversation that is not the caller's", async () => {
    expect((await byKey(await key(), "presence.set", { looking: true, conversationId: null })).status).toBe(403);
    await ada.call("presence.set", { looking: true, conversationId: null });
    await expect(ada.call("presence.set", { looking: false, conversationId: "nobody-has-this" })).rejects.toMatchObject({ code: "not-found" });
    // It is not left in use for that.
    expect(server.core.services.bus.inUse(server.core.services.accounts.users()[0]?.id as string)).toEqual([]);
  });
});
