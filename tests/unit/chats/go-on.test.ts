import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { FakeReply, Script } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";
import { nextStep } from "../../../packages/core/src/conversation/render.ts";
import { Jobs } from "../../../packages/core/src/jobs/jobs.ts";
import { startsOf } from "../../../packages/core/src/starts/starts.ts";
import { readServerValue, writeServerSettings } from "../../../packages/core/src/storage/settings.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import { createHarness } from "../../fixtures/harness.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
/** Answers the same whatever is asked, so a model that only looks learns nothing. */
const search = defineTool({ name: "search", description: "Searches.", kinds: ["agent"], parameters: z.object({ n: z.number() }), run: async () => ({ text: "Nothing found.", summary: "nothing" }) });
const write = defineTool({ name: "write", description: "Writes.", kinds: ["agent"], parameters: z.object({ n: z.number() }), run: async () => ({ text: "Written.", summary: "written" }) });
const tools = () => [search, write];
/** Asks for the same two things over and over. */
const stuck: Script = (_request, index) => ({ calls: [{ name: "search", args: { n: index % 2 } }] });
const paused = 'Paused after 50 steps, because the last ones brought nothing new. Say what to do differently, or choose "Go on".';
const path = (h: Harness, id: string) => h.ada.conversations.path(id);
const notices = (h: Harness, id: string, label: string) => path(h, id).filter((event) => event.kind === "notice" && event.body.label === label);
const isWorking = "It is still working.";
const nothing = "There is nothing to go on with. Send a message instead.";

describe("a look every 40 steps", () => {
  it("warns a stuck model once and then pauses it", async () => {
    const h = await createHarness(stuck, { tools });
    const { id } = h.create({ kind: "agent" });
    await h.say(id, "find it");
    expect(h.model.requests).toHaveLength(50);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: paused });
    expect(notices(h, id, "progress")).toHaveLength(1);
    const told = (index: number) => JSON.stringify(h.model.requests[index]?.messages).includes("Your last steps brought nothing new.");
    expect([told(39), told(40)]).toEqual([false, true]);
  });

  it("lets a model go on that wrote a file after the warning, and looks again 40 steps later", async () => {
    const h = await createHarness((_r, i) => (i === 95 ? { text: "Done." } : { calls: [{ name: i === 44 || i === 70 ? "write" : "search", args: { n: i < 40 ? i % 2 : i } }] }), { tools });
    const { id } = h.create({ kind: "agent" });
    await h.say(id, "find it");
    expect(h.model.requests).toHaveLength(96);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Done." });
    expect(notices(h, id, "progress")).toHaveLength(1);
  });

  it("begins to count anew when the person writes meanwhile", async () => {
    const h = await createHarness(stuck, { tools });
    const { id } = h.create({ kind: "agent" });
    h.model.script = (request, index) => {
      if (index === 29) void h.engine.deliver(h.ada, id, { text: "try the other shelf", attachments: [] });
      return index === 60 ? { text: "Done." } : stuck(request, index);
    };
    await h.say(id, "find it");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop" });
    expect(notices(h, id, "progress")).toEqual([]);
  });

  it("does not come before a lower limit, whose words offer to go on too", async () => {
    const h = await createHarness(stuck, { tools, turnLimit: () => 3 });
    const { id } = h.create({ kind: "agent" });
    await h.say(id, "find it");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped", problem: 'Paused after 3 steps. Send a message to let it continue, or choose "Go on".' });
  });
});

describe("Go on", () => {
  it("takes the note of the pause away, tells the model and counts from nothing", async () => {
    const h = await createHarness(stuck, { tools });
    const { id } = h.create({ kind: "agent" });
    await h.say(id, "find it");
    h.model.script = (request, index) => (index === 90 ? { text: "Found it." } : stuck(request, index));
    h.engine.goOn(h.ada, id);
    await expect.poll(() => h.engine.isRunning(id), { timeout: 10_000 }).toBe(false);
    expect(h.model.requests).toHaveLength(91);
    expect(h.model.requests[50]?.messages.at(-1)?.content).toContain("<notice>The person looked at your work and wants you to go on.</notice>");
    expect(h.reply(id)?.body).toMatchObject({ finish: "stop", text: "Found it." });
    expect(path(h, id).filter((event) => event.kind === "assistant" && event.body.finish === "stopped")).toEqual([]);
    // The second look was after 40 more steps, not at once.
    expect(notices(h, id, "progress")).toHaveLength(2);
  });

  it("is refused while it works, after another message, and when nothing was paused", async () => {
    const h = await createHarness(() => ({ text: "word ".repeat(200), delayMs: 20 }), { tools });
    const { id } = h.create({ kind: "agent" });
    expect(() => h.engine.goOn(h.ada, id)).toThrow(nothing);
    const { finished } = await h.engine.send(h.ada, id, { text: "go", attachments: [] });
    expect(() => h.engine.goOn(h.ada, id)).toThrow(isWorking);
    await h.engine.stop(id);
    await finished;
    // The person stopped it, so there was no pause.
    expect(() => h.engine.goOn(h.ada, id)).toThrow(nothing);
    h.model.script = stuck;
    await h.say(id, "again");
    expect(h.reply(id)?.body).toMatchObject({ problem: paused });
    h.engine.append(h.ada, id, "user", { text: "something else", attachments: [] });
    expect(() => h.engine.goOn(h.ada, id)).toThrow(nothing);
  });

  it("gives the model a step for its own label and for one that begins with it", async () => {
    const h = await createHarness(() => ({ text: "Done." }));
    const { id } = h.create();
    await h.say(id, "go");
    for (const [label, step] of [["mode", "done"], ["progress", "done"], ["go-onwards", "done"], ["goal", "done"], ["goal:clear", "done"], ["swarm", "done"], ["goal:check", "model"], ["swarm:again", "model"], ["go-on:tests", "model"], ["go-on", "model"]] as const) {
      h.engine.append(h.ada, id, "notice", { label, text: "x" });
      expect(nextStep(path(h, id)).step, label).toBe(step);
    }
  });
});

describe("a job", () => {
  const open: (() => Promise<void>)[] = [];
  afterEach(async () => { for (const close of open.splice(0)) await close(); });
  const setUp = async (script: Script) => {
    const h = await createHarness(script, { tools, recorded: (space, id, event) => jobs?.recorded(space, id, event) });
    let jobs: Jobs | undefined;
    const start = () => {
      jobs = new Jobs({
        spaces: h.spaces, engine: h.engine, userIds: () => ["ada"], push: () => {}, log: (line) => h.log.push(line), workspaceExists: () => true, place: () => ({ host: "fake:1", most: 1 }),
        settings: () => ({ limits: { turns: 200, minutes: 240, runningJobs: 1 } }) as never,
        createConversation: (space, input) => h.create({ kind: "agent", workspaceId: input.workspaceId, window: "agent", mode: input.mode }, space),
      });
      jobs.start();
      return jobs;
    };
    start();
    const now = () => jobs as Jobs;
    open.push(async () => { now().close(); await h.engine.stopAll(); });
    const job = now().create(h.ada, { kind: "agent", prompt: "find it", workspaceId: "w", mode: "ask" });
    const until = (state: string) => expect.poll(() => now().get(h.ada, job.id).state, { timeout: 20_000 }).toBe(state);
    return { h, job, until, jobs: now, start };
  };

  it("that was paused after 50 steps gets 40 more before the next look when it is resumed", async () => {
    const { h, job, until, jobs } = await setUp(stuck);
    await until("paused");
    expect(jobs().get(h.ada, job.id).problem).toBe(paused);
    h.model.script = (request, index) => (index === 89 ? { text: "Found it." } : stuck(request, index));
    jobs().resume(h.ada, job.id);
    await until("finished");
    expect(h.model.requests).toHaveLength(90);
    expect(notices(h, job.conversationId, "go-on")).toHaveLength(1);
    expect(notices(h, job.conversationId, "progress")).toHaveLength(1);
  });

  it("that is taken up after a restart is not told that the person looked", async () => {
    const slow: FakeReply = { text: "word ".repeat(2000), delayMs: 20 };
    const { h, job, until, jobs, start } = await setUp((_r, index) => (index === 0 ? { calls: [{ name: "search", args: { n: 0 } }] } : slow));
    await expect.poll(() => h.model.requests.length, { timeout: 10_000 }).toBe(2);
    jobs().close();
    await h.engine.stop(job.conversationId);
    h.model.script = () => ({ text: "Found it." });
    start();
    await until("finished");
    expect(notices(h, job.conversationId, "go-on")).toEqual([]);
    expect(JSON.stringify(h.model.requests.at(-1))).not.toContain("wants you to go on");
  });

  it("that is resumed while it is being summarised is told so once it runs", async () => {
    const { h, job, until, jobs } = await setUp(stuck);
    await until("paused");
    // Another job has the one place, so this one waits in the queue, and its summary waits for the model.
    h.model.script = () => ({ text: "word ".repeat(2000), delayMs: 20 });
    const other = jobs().create(h.ada, { kind: "agent", prompt: "something else", workspaceId: "w", mode: "ask" });
    await expect.poll(() => h.model.requests.length, { timeout: 10_000 }).toBe(51);
    const summary = h.engine.compactNow(h.ada, job.conversationId).catch(() => undefined);
    const { length } = path(h, job.conversationId);
    jobs().resume(h.ada, job.id);
    expect(path(h, job.conversationId)).toHaveLength(length);
    await h.engine.stop(job.conversationId);
    await summary;
    h.model.script = () => ({ text: "Found it." });
    await jobs().cancel(h.ada, other.id);
    await until("finished");
    expect(notices(h, job.conversationId, "go-on")).toHaveLength(1);
  });
});

describe("on the server", () => {
  const servers: TestServer[] = [];
  afterEach(async () => { for (const server of servers.splice(0)) await server.stop(); });
  const start = async (options: Parameters<typeof startTestServer>[0] = {}) => { const server = await startTestServer(options); servers.push(server); return server; };
  const restart = async (server: TestServer) => { await server.stop(); servers.splice(servers.indexOf(server), 1); return start({ dir: server.dir }); };
  /** The tool is there with and without a command sandbox. */
  const looking: Script = (_request, index) => ({ calls: [{ name: "find", args: { kind: "skills", query: `pelican ${index}` } }] });

  it("a paused chat goes on, and a paused job is resumed", async () => {
    const server = await start({ script: looking });
    const ada = await server.administrator();
    const { limits } = await ada.call("server.settings", {});
    expect(limits.turns).toBe(200);
    await ada.confirmed("server.updateSettings", { limits: { ...limits, turns: 2 } });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.say(id, "go");
    server.model.script = () => ({ text: "Found it." });
    await ada.call("conversations.goOn", { id });
    await ada.settled(id);
    expect(server.model.requests.at(-1)?.messages.at(-1)?.content).toContain("wants you to go on");
    await expect(ada.call("conversations.goOn", { id })).rejects.toThrow(nothing);

    server.model.script = looking;
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const job = await ada.call("jobs.create", { prompt: "go", workspaceId: workspace.id, mode: "ask" });
    const state = async () => (await ada.call("jobs.list", {}))[0]?.state;
    await expect.poll(state, { timeout: 20_000 }).toBe("paused");
    server.model.script = () => ({ text: "word ".repeat(200), delayMs: 20 });
    await ada.call("conversations.goOn", { id: job.conversationId });
    await expect.poll(state).toBe("running");
    await expect(ada.call("conversations.goOn", { id: job.conversationId })).rejects.toThrow(isWorking);
    await ada.call("jobs.pause", { id: job.id });
    await expect(ada.call("conversations.goOn", { id: job.conversationId })).rejects.toThrow(nothing);
  });

  it("raises a limit of 40 steps once, for the server and in schedules, and keeps a 40 that is chosen afterwards", async () => {
    let server = await start();
    const ada = await server.administrator();
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const schedule = (name: string, turns: number) => ada.call("schedules.save", { name, prompt: "go", workspaceId: workspace.id, mode: "ask", limits: { turns }, enabled: true, cron: "0 4 * * *", timeZone: "UTC" });
    await schedule("usual", 40);
    await schedule("own", 60);
    // As a server from before this left it.
    const { db } = server.core.services;
    writeServerSettings(db, { limits: { ...server.core.services.settings().limits, turns: 40 } });
    db.run("DELETE FROM settings WHERE name = 'limits-raised'");
    const values = () => {
      const { settings, spaces, accounts } = server.core.services;
      return { server: settings().limits.turns, schedules: Object.fromEntries(startsOf(server.core.services).schedules(spaces.get(accounts.users()[0]?.id as string)).map((each) => [each.name, each.limits.turns])) };
    };
    server = await restart(server);
    expect(values()).toEqual({ server: 200, schedules: { usual: 200, own: 60 } });
    expect(readServerValue(server.core.services.db, "limits-raised", false)).toBe(true);
    writeServerSettings(server.core.services.db, { limits: { ...server.core.services.settings().limits, turns: 40 } });
    server = await restart(server);
    expect(values()).toEqual({ server: 40, schedules: { usual: 200, own: 60 } });
  });

  it("keeps the 40 steps that a new server was told to begin with", async () => {
    const server = await start({ env: { NH_JOB_TURNS: "40" } });
    expect(server.core.services.settings().limits.turns).toBe(40);
  });
});
