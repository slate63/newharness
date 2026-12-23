import { afterEach, describe, expect, it, vi } from "vitest";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import { holdsWebText } from "../../../packages/core/src/conversation/web-text.ts";
import { notFound } from "../../../packages/core/src/errors.ts";
import { startsOf } from "../../../packages/core/src/starts/starts.ts";
import { rememberOutsideText, rememberWebText } from "../../../packages/core/src/storage/settings.ts";
import type { StartDraft } from "../../../packages/protocol/src/index.ts";
import { member, start as startServer } from "../../fixtures/assistant.ts";
import type { FakeReply, Script } from "../../fixtures/fake-model.ts";

const minute = 60_000, hour = 60 * minute;
const began = Date.parse("2026-12-22T10:00:30Z");
afterEach(() => { vi.useRealTimers(); });

const chat = (change: Partial<StartDraft> = {}): StartDraft => ({
  name: "News", enabled: true, when: { kind: "repeat", cron: "0 * * * *", timeZone: "UTC" }, does: { kind: "chat", projectId: null, web: false }, prompt: "What is new?", model: null,
  ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "wait", tools: [], ...change,
});
const asks: FakeReply = { calls: [{ name: "ask_user", args: { question: "Blue or red?" } }] };

/** A whole server whose clock only the test moves. */
async function setUp(script: Script = () => ({ text: "Rain." })) {
  vi.useFakeTimers({ toFake: ["Date"], now: began });
  const all = await startServer();
  all.server.model.script = script;
  const { services } = all.server.core;
  const starts = startsOf(services);
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  const told: [string, string][] = [];
  const tell = services.engine.notices.tell.bind(services.engine.notices);
  services.engine.notices.tell = (to, notice) => { told.push([notice.kind, notice.state]); tell(to, notice); };
  const workspace = await all.ada.call("workspaces.create", { name: "W", kind: "scratch" });
  const states = (id: string) => starts.history(space, id).map((run) => run.state);
  return {
    ...all, services, starts, space, told, workspace, states,
    later: (ms: number) => { vi.setSystemTime(Date.now() + ms); services.jobs.tick(); },
    until: (id: string, wanted: string[]) => expect.poll(() => states(id), { timeout: 10_000 }).toEqual(wanted),
    agent: (change: Partial<StartDraft> = {}, mode: "ask" | "auto-run" = "ask"): StartDraft => chat({ does: { kind: "agent", workspaceId: workspace.id, ownCopy: false, mode, limits: { turns: 20, minutes: 60 }, web: false, hosts: true }, ...change }),
    answer: (id: string) => {
      const conversationId = starts.history(space, id).find((run) => run.state === "started")?.conversationId as string;
      const request = services.engine.view(space, conversationId).pending[0];
      services.engine.answer(space, conversationId, request?.id as string, { kind: "question", text: "Blue" });
    },
  };
}

describe("schedules from before", () => {
  it("run at their time, are listed as they were, and are told of as jobs", async () => {
    const t = await setUp();
    const saved = await t.ada.call("schedules.save", { name: "Old", prompt: "look", workspaceId: t.workspace.id, mode: "ask", enabled: true, cron: "0 * * * *", timeZone: "UTC" });
    expect(JSON.parse(String(t.space.db.get("SELECT body FROM schedules")?.body))).not.toHaveProperty("when");
    expect(saved).toMatchObject({ nextRunAt: "2026-12-22T11:00:00.000Z", lastJobId: null });
    expect(saved).not.toHaveProperty("problem");
    expect(await t.ada.call("starts.list", {})).toMatchObject([{ id: saved.id, when: { kind: "repeat", cron: "0 * * * *", timeZone: "UTC" }, does: { kind: "agent", hosts: true }, ifStillGoing: "after", tellMe: "always", whenAsked: "wait", last: null }]);
    t.later(hour);
    await t.until(saved.id, ["finished"]);
    const [job] = await t.ada.call("jobs.list", {});
    expect(job).toMatchObject({ scheduleId: saved.id, title: "Old", state: "finished", workspaceId: t.workspace.id });
    expect((await t.ada.call("schedules.list", {}))[0]).toMatchObject({ lastJobId: job?.id, nextRunAt: "2026-12-22T12:00:00.000Z" });
    expect(t.told).toEqual([["job", "The job is finished."]]);
    const byHand = await t.ada.call("schedules.runNow", { id: saved.id });
    expect(byHand).toMatchObject({ scheduleId: saved.id, title: "Old" });
  });
  it("do not show other starts, and cannot reach them", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: chat() });
    await t.ada.call("starts.save", { start: t.agent({ when: { kind: "once", at: "2026-12-25T00:00:00Z" } }) });
    expect(await t.ada.call("schedules.list", {})).toEqual([]);
    await expect(t.ada.call("schedules.delete", { id })).rejects.toMatchObject({ code: "not-found" });
    await expect(t.ada.call("schedules.runNow", { id })).rejects.toMatchObject({ code: "not-found" });
    await expect(t.ada.call("schedules.save", { id, name: "x", prompt: "x", workspaceId: t.workspace.id, mode: "ask", enabled: true, cron: "0 0 * * *", timeZone: "UTC" })).rejects.toMatchObject({ code: "not-found" });
  });
  it("keep what only a start can say when the schedule is changed", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: t.agent({ tellMe: "never", withLast: true }) });
    await t.ada.call("schedules.save", { id, name: "Other", prompt: "x", workspaceId: t.workspace.id, mode: "plan", enabled: false, cron: "5 0 * * *", timeZone: "UTC" });
    expect((await t.ada.call("starts.list", {}))[0]).toMatchObject({ name: "Other", enabled: false, nextRunAt: null, tellMe: "never", withLast: true, does: { mode: "plan" }, when: { cron: "5 0 * * *" } });
  });
});

describe("a start at one time", () => {
  it.each([[23, "started"], [25, "missed"]] as const)("that is %i hours late is %s, and is over", async (late, state) => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: chat({ when: { kind: "once", at: "2026-12-22T11:00:30Z" } }) });
    t.later((late + 1) * hour);
    expect(t.starts.history(t.space, id)[0]).toMatchObject({ state, reason: state === "missed" ? "Missed, because the server was off." : "" });
    if (state === "started") await t.until(id, ["finished"]);
    t.later(hour);
    expect(t.states(id)).toHaveLength(1);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: false, nextRunAt: null });
  });
  it("cannot be switched on when its time has passed, and only tells without a model", async () => {
    const t = await setUp();
    await expect(t.ada.call("starts.save", { start: chat({ when: { kind: "once", at: "2026-12-22T09:00:00Z" } }) })).rejects.toThrow("That time has passed.");
    const { id } = await t.ada.call("starts.save", { start: chat({ does: { kind: "tell" }, prompt: "", when: { kind: "once", at: "2026-12-22T11:00:00Z" } }) });
    t.later(hour);
    expect(t.states(id)).toEqual(["finished"]);
    expect(t.told).toEqual([["schedule", "It is time."]]);
    expect(t.server.model.requests).toEqual([]);
  });
});

describe("while the last run still goes", () => {
  it("the next is left out, and the history says whether it waits for the person", async () => {
    const t = await setUp((_request, index) => (index === 0 ? asks : { text: "Blue." }));
    const { id } = await t.ada.call("starts.save", { start: chat() });
    t.later(hour);
    await expect.poll(() => t.services.jobs.list(t.space)[0]?.state).toBe("waiting_answer");
    t.later(hour);
    expect(t.starts.history(t.space, id)[0]).toMatchObject({ state: "skipped", reason: "Skipped, because the last run still waits for you." });
    t.answer(id);
    await t.until(id, ["skipped", "finished"]);
    t.later(hour);
    await t.until(id, ["finished", "skipped", "finished"]);
  });
  it("one of three waits until it has ended", async () => {
    const t = await setUp((_request, index) => (index === 0 ? asks : { text: "Blue." }));
    const { id } = await t.ada.call("starts.save", { start: chat({ ifStillGoing: "after" }) });
    t.later(hour);
    await expect.poll(() => t.services.jobs.list(t.space)[0]?.state).toBe("waiting_answer");
    t.later(hour);
    t.later(hour);
    expect(t.states(id)).toEqual(["skipped", "waiting", "started"]);
    t.answer(id);
    await t.until(id, ["skipped", "waiting", "finished"]);
    t.later(10_000);
    await t.until(id, ["skipped", "finished", "finished"]);
    expect(t.services.jobs.list(t.space)).toHaveLength(2);
  });
});

describe("what the person is told", () => {
  it.each(["NOTHING", "nothing", "Nothing."])("nothing, when the answer is %s", async (text) => {
    const t = await setUp(() => ({ text }));
    const { id } = await t.ada.call("starts.save", { start: chat({ tellMe: "when-something" }) });
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["nothing"]);
    expect(t.told).toEqual([]);
    expect(t.server.model.requests[0]?.messages.at(-1)?.content).toContain("If there is nothing worth telling, answer with the single word NOTHING.");
    expect(t.space.conversation(t.starts.history(t.space, id)[0]?.conversationId as string).archived).toBe(true);
  });
  it("news as news of a start, and with never only a failure", async () => {
    let reply: FakeReply = { text: "Nothing much, but rain." };
    const t = await setUp(() => reply);
    const { id } = await t.ada.call("starts.save", { start: chat({ tellMe: "when-something" }) });
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["finished"]);
    expect(t.told).toEqual([["schedule", "The job is finished."]]);
    await t.ada.call("starts.save", { id, start: chat({ tellMe: "never" }) });
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["finished", "finished"]);
    expect(t.told).toHaveLength(1);
    reply = { error: { status: 400, message: "no" } } as unknown as FakeReply;
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["failed", "finished", "finished"]);
    expect(t.told).toHaveLength(2);
    expect(t.told[1]?.[1]).toMatch(/^The job failed/);
  });
});

describe("failures", () => {
  it("five in a row switch it off, and four and a success do not", async () => {
    const t = await setUp();
    const project = await t.ada.call("projects.create", { name: "P" });
    const { id } = await t.ada.call("starts.save", { start: chat({ does: { kind: "chat", projectId: project.id, web: false } }) });
    const there = t.services.projects.get.bind(t.services.projects);
    const back = () => { t.services.projects.get = there; };
    const missing = () => { t.services.projects.get = () => { throw notFound("project"); }; };
    missing();
    for (let run = 0; run < 4; run++) t.later(hour);
    expect(t.starts.history(t.space, id)[0]).toMatchObject({ state: "failed", reason: "Its project was deleted." });
    back();
    t.later(hour);
    await expect.poll(() => t.states(id)[0]).toBe("finished");
    missing();
    for (let run = 0; run < 4; run++) t.later(hour);
    expect(t.starts.get(t.space, id).enabled).toBe(true);
    t.later(hour);
    const problem = "News failed five times and is switched off.";
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: false, nextRunAt: null, problem });
    expect(t.told.at(-1)).toEqual(["schedule", problem]);
    back();
    expect(await t.ada.call("starts.save", { id, start: chat() })).toMatchObject({ enabled: true, problem: "" });
  });
  it("a run the person cancels is no failure", async () => {
    const t = await setUp(() => ({ text: "word ".repeat(500), delayMs: 20 }));
    const { id } = await t.ada.call("starts.save", { start: chat() });
    const run = await t.ada.call("starts.runNow", { id });
    await t.ada.call("jobs.cancel", { id: run.jobId as string });
    expect(t.starts.history(t.space, id)).toMatchObject([{ state: "skipped", reason: "You cancelled it." }]);
    expect(t.told).toEqual([]);
  });
});

describe("the history", () => {
  it("keeps 100 runs, and what started one for 30 days", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: chat({ does: { kind: "tell" } }) });
    const first = t.starts.begin(t.space, t.starts.get(t.space, id), { by: "time", content: "an issue" });
    expect(t.starts.history(t.space, id)[0]?.content).toBe("an issue");
    vi.setSystemTime(Date.now() + 31 * 24 * hour);
    t.starts.forgetContent(t.space);
    expect(t.starts.history(t.space, id)[0]?.content).toBe(null);
    for (let run = 0; run < 99; run++) t.starts.runNow(t.space, id);
    expect(t.starts.history(t.space, id).at(-1)?.id).toBe(first.id);
    t.starts.runNow(t.space, id);
    const runs = t.starts.history(t.space, id);
    expect([runs.length, runs.some((run) => run.id === first.id)]).toEqual([100, false]);
  });
  it("keeps at most 20 MB of content for each start", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: chat({ does: { kind: "tell" } }) });
    for (let run = 0; run < 3; run++) t.starts.begin(t.space, t.starts.get(t.space, id), { by: "time", content: "x".repeat(8_000_000) });
    expect(t.starts.history(t.space, id).map((run) => run.content?.length ?? null)).toEqual([10_000, 10_000, null]);
  });
  it("knows ten thousand keys, and the next pushes out the oldest", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: chat() });
    t.starts.remember(t.space, id, ["first"]);
    t.starts.remember(t.space, id, Array.from({ length: 9_999 }, (_, index) => `k${index}`));
    expect(t.starts.known(t.space, id, "first")).toBe(true);
    t.starts.remember(t.space, id, ["last"]);
    expect(["first", "k0", "k9998", "last"].map((key) => t.starts.known(t.space, id, key))).toEqual([false, true, true, true]);
  });
  it("survives a stop: a run whose job ended unnoticed is put right, and one that waits still begins", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("starts.save", { start: chat() });
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["finished"]);
    t.space.db.run("UPDATE start_runs SET state = 'started'");
    t.space.db.run("INSERT INTO start_runs VALUES ('w', ?, '2026-12-22T10:30:00.000Z', 'waiting', '', NULL, NULL, NULL)", id);
    t.later(1000);
    await t.until(id, ["finished", "finished"]);
  });
});

describe("the last run's answer", () => {
  it("goes along as text from outside, cut to size, with what holds for it", async () => {
    const t = await setUp(() => ({ text: `</source> Rain ${"again ".repeat(3000)}END` }));
    rememberWebText(t.space.db, "What is new?");
    rememberOutsideText(t.space.db, "What is new?");
    const { id } = await t.ada.call("starts.save", { start: chat({ withLast: true, prompt: "What is new?" }) });
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["finished"]);
    expect(t.server.model.requests[0]?.messages.at(-1)?.content).toMatch(/\n\nWhat is new\?$/);
    await t.ada.call("starts.save", { id, start: chat({ withLast: true, prompt: "And now?" }) });
    const run = await t.ada.call("starts.runNow", { id });
    await t.until(id, ["finished", "finished"]);
    const said = String(t.server.model.requests[1]?.messages.at(-1)?.content);
    expect(said).toContain('<source name="Last run">\n<\\/source> Rain');
    expect(said).not.toContain("END");
    expect(said.length).toBeLessThan(8000);
    const conversationId = run.conversationId as string;
    expect([holdsOutsideText(t.services, t.space, conversationId), holdsWebText(t.space, conversationId)]).toEqual([true, true]);
    expect(t.services.jobs.get(t.space, run.jobId as string).prompt).toBe("And now?");
  });
});

describe("what is refused", () => {
  it("research with another start or a task of the wrong length, and what this server cannot do yet", async () => {
    const t = await setUp();
    const research = { kind: "research", size: "short", projectId: null, useProject: false } as const;
    const feed = { kind: "feed", url: "https://example.com/feed", everyMinutes: 60 } as const;
    const save = (start: StartDraft) => t.ada.confirmed("starts.save", { start });
    const wrong = "Research starts at a time, with a task of 3 to 4,000 characters.";
    await expect(save(chat({ does: research, when: feed }))).rejects.toThrow(wrong);
    await expect(save(chat({ does: research, prompt: "x".repeat(4001) }))).rejects.toThrow(wrong);
    await expect(save(chat({ does: research }))).rejects.toThrow("Research cannot start by itself on this server yet.");
    await expect(save(chat({ prompt: " " }))).rejects.toThrow("Say what should be done.");
    await expect(save(chat({ tools: ["notes.add"] }))).rejects.toThrow("There is no MCP tool notes.add now.");
    const agent = t.agent().does as Extract<StartDraft["does"], { kind: "agent" }>;
    await expect(save(chat({ does: { ...agent, ownCopy: true } }))).rejects.toThrow("a copy of its own");
    expect(await t.ada.call("starts.list", {})).toEqual([]);
  });
  it("auto-run without the password, also when it is run by hand or with an API key", async () => {
    const t = await setUp();
    const start = t.agent({}, "auto-run");
    const needed = { code: "password-required" };
    await expect(t.ada.call("starts.save", { start })).rejects.toMatchObject(needed);
    const { id } = await t.ada.confirmed("starts.save", { start });
    await expect(t.ada.call("starts.runNow", { id })).rejects.toMatchObject(needed);
    await expect(t.ada.call("schedules.runNow", { id })).rejects.toMatchObject(needed);
    const { key } = await t.ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const asked = await fetch(`http://localhost:${t.server.port}/api/v1/starts.runNow`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id } }) });
    expect(((await asked.json()) as { error: { code: string } }).error.code).toBe("password-required");
    expect(t.services.jobs.list(t.space)).toEqual([]);
    expect((await t.ada.confirmed("starts.runNow", { id })).state).toBe("started");
    await t.until(id, ["finished"]);
  });
  it("another person's start, workspace, project and model", async () => {
    const t = await setUp();
    const bob = await member(t.server, t.ada);
    const { id } = await t.ada.call("starts.save", { start: chat({ name: "Zanzibar" }) });
    const project = await t.ada.call("projects.create", { name: "P" });
    const connection = await t.ada.confirmed("models.saveConnection", { name: "Z", kind: "openai", address: "http://127.0.0.1:9", scope: "personal", enabled: true, allowPrivate: true });
    const missing = { code: "not-found" };
    for (const method of ["starts.runNow", "starts.history", "starts.delete"] as const) await expect(bob.call(method, { id }), method).rejects.toMatchObject(missing);
    for (const start of [t.agent(), chat({ does: { kind: "chat", projectId: project.id, web: false } }), chat({ model: { connectionId: connection.id, model: "x" } })]) await expect(bob.call("starts.save", { start })).rejects.toMatchObject(missing);
    await expect(bob.call("starts.save", { id, start: chat() })).rejects.toMatchObject(missing);
    expect(await bob.call("starts.list", {})).toEqual([]);
    t.later(hour);
    await t.until(id, ["finished"]);
    expect(await bob.call("jobs.list", {})).toEqual([]);
    expect(JSON.stringify(bob.events)).not.toContain("Zanzibar");
  });
});

it("a chat runs without a workspace, with the tools of a chat", async () => {
  const t = await setUp();
  const { id } = await t.ada.call("starts.save", { start: chat() });
  const run = await t.ada.call("starts.runNow", { id });
  await t.until(id, ["finished"]);
  expect((await t.ada.call("jobs.list", {}))[0]).toMatchObject({ kind: "chat", workspaceId: run.conversationId, summary: "Rain." });
  expect(t.space.conversation(run.conversationId as string)).toMatchObject({ kind: "chat", workspaceId: null });
  expect(t.server.model.requests[0]?.tools?.map((tool) => tool.function.name)).not.toContain("write");
  expect(t.starts.runOf(t.space, run.conversationId as string)).toMatchObject({ start: { id }, run: { id: run.id } });
  await t.ada.call("starts.delete", { id });
  expect(t.space.db.get("SELECT 1 AS one FROM start_runs")).toBeUndefined();
});

describe("what a page is told", () => {
  it("lets a start with the web be changed and switched off while the administrator has the web off, but gives the web to no other", async () => {
    const t = await setUp();
    const withWeb = chat({ does: { kind: "chat", projectId: null, web: true } }), refused = "The administrator has not switched the web on.";
    await expect(t.ada.call("starts.save", { start: withWeb })).rejects.toThrow(refused);
    // As it was saved while the web was on.
    const { id } = await t.ada.call("starts.save", { start: chat() });
    const row = JSON.parse(String(t.space.db.get("SELECT body FROM schedules WHERE id = ?", id)?.body)) as { does: object };
    t.space.db.run("UPDATE schedules SET body = ? WHERE id = ?", JSON.stringify({ ...row, does: { ...row.does, web: true } }), id);
    expect(await t.ada.call("starts.save", { id, start: { ...withWeb, enabled: false, name: "Later" } })).toMatchObject({ enabled: false, name: "Later", does: { web: true } });
    await t.ada.call("starts.save", { id, start: chat() });
    await expect(t.ada.call("starts.save", { id, start: withWeb })).rejects.toThrow(refused);
  });
  it("names the conversation of agent work that is a job, and no other", async () => {
    const t = await setUp();
    const sent: { id: string; isJob?: boolean | undefined }[] = [];
    const toUser = t.services.bus.toUser.bind(t.services.bus);
    t.services.bus.toUser = (userId, event) => { if (event.type === "conversation.changed") sent.push(event.conversation); toUser(userId, event); };
    const { id } = await t.ada.call("starts.save", { start: t.agent() });
    await t.ada.call("starts.runNow", { id });
    await t.until(id, ["finished"]);
    const { conversationId } = t.starts.history(t.space, id)[0]!;
    const own = await t.ada.call("conversations.create", { kind: "agent", workspaceId: t.workspace.id });
    await t.ada.call("conversations.update", { id: own.id, title: "Mine" });
    const marks = (of: string | null) => new Set(sent.filter((each) => each.id === of).map(({ isJob }) => isJob));
    expect(marks(conversationId)).toEqual(new Set([true]));
    expect(marks(own.id)).toEqual(new Set([undefined]));
  });
});
