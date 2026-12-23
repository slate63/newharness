import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sizeLimits } from "../../../apps/web/src/research/sizes.ts";
import { UserError } from "../../../packages/core/src/errors.ts";
import { featureModules } from "../../../packages/core/src/features.ts";
import type { SearchAdapter } from "../../../packages/core/src/online/search/adapter.ts";
import { webOf } from "../../../packages/core/src/online/web.ts";
import { type Researches, researchOf } from "../../../packages/core/src/research/research.ts";
import { type Run, sizes, type Steps } from "../../../packages/core/src/research/run.ts";
import { type ResearchStep, workedMs } from "../../../packages/core/src/research/store.ts";
import type { Services } from "../../../packages/core/src/server/services.ts";
import { DatabaseError } from "../../../packages/core/src/storage/database.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import type { Params, Research, ResearchPlan } from "../../../packages/protocol/src/index.ts";
import { ModelError } from "../../../packages/runtime/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const plan: ResearchPlan = { title: "Herons", questions: [], parts: [{ text: "Where they live", queries: ["heron habitat"] }] };
const order: ResearchStep[] = ["search", "read", "outline", "write", "summary"];
const second = 1000, minute = 60 * second;
const service: SearchAdapter = { id: "wikipedia", keeps: true, host: () => "en.wikipedia.org:443", search: async () => [] };

const running: TestServer[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(running.splice(0).map((server) => server.stop())); });

/** A door that a piece waits at until the test opens it. */
function door() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => { open = resolve; });
  return { open: () => open(), passed };
}
/** Gives everything that could go on the chance to. */
const rest = async () => { for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** A whole server with made-up steps, whose research goes by a clock that only the test moves. */
async function setUp(options: Parameters<typeof startTestServer>[0] = {}) {
  const t = {
    at: Date.now(), server: undefined as unknown as TestServer, ada: undefined as unknown as TestClient, research: undefined as unknown as Researches, space: undefined as unknown as UserSpace,
    /** What was begun, and what came to its end. */ begun: [] as string[], done: [] as string[],
    /** Called in each piece, by its key. */ during: async (_key: string, _run: Run): Promise<void> => {},
    steps: undefined as unknown as Steps,
  };
  /** In place of the real steps before the server starts, because it goes on with research at once. */
  const made = { name: "made", create: (services: Services) => {
    webOf(services).adapters = [service];
    t.research = researchOf(services);
    t.research.clock.now = () => t.at;
    t.research.steps = t.steps;
    return {};
  } };
  const features = [...featureModules, made];
  const use = (server: TestServer) => { t.server = server; running.push(server); };
  const get = (id: string, who = t.ada) => who.call("research.get", { id });
  const helpers = {
    get,
    /** Ends the server and starts it again on the same data. */
    async restart() {
      const { dir, model, modelPort } = t.server;
      await running.splice(running.indexOf(t.server), 1)[0]?.stop();
      const { password } = t.ada;
      use(await startTestServer({ dir, model, modelPort, features }));
      t.ada = new TestClient(t.server.port);
      await t.ada.signIn("signin", { username: "ada", password });
      await t.ada.connect();
      t.space = t.server.core.services.spaces.get(t.space.id);
      t.research.tick();
    },
    later(ms: number) { t.at += ms; t.research.tick(); },
    start: (change: Partial<Params<"research.start">> = {}, who = t.ada) => who.call("research.start", { conversationId: null, question: "Where do herons live?", size: "short", askFirst: false, ...change }),
    async reaches(id: string, state: Research["state"], who = t.ada) {
      await expect.poll(async () => (await get(id, who)).state, { timeout: 15_000 }).toBe(state);
      return get(id, who);
    },
    begins: (key: string) => expect.poll(() => t.begun.filter((each) => each === key).length, { timeout: 15_000 }).toBe(1),
    /** What the person was told outside the chat. */
    told: () => t.ada.events.flatMap((event) => (event.type === "notification" && event.kind === "research" ? [[event.conversationId, event.body.split("\n")[0]]] : [])),
    notices: (id: string) => t.space.conversations.path(id).flatMap((event) => (event.kind === "notice" ? [event.body] : [])),
  };
  t.steps = {
    plan: async () => plan,
    work: async (run) => {
      const texts: string[] = [];
      for (const step of order) {
        texts.push(await run.piece(step, "1", async () => {
          t.begun.push(step);
          await t.during(step, run);
          t.done.push(step);
          return `<${step}>`;
        }));
      }
      return { title: "On herons", summary: "They live by water.", report: `# On herons\n\n${texts.join(" ")}\n` };
    },
  };
  use(await startTestServer({ features, ...options }));
  t.ada = await t.server.administrator();
  await t.ada.confirmed("web.saveSettings", { provider: "wikipedia" });
  t.space = t.server.core.services.spaces.get((await t.ada.call("server.info", {})).user.id);
  return Object.assign(t, helpers);
}
type Setup = Awaited<ReturnType<typeof setUp>>;
const report = "# On herons\n\n<search> <read> <outline> <write> <summary>\n";
const reportOf = async (t: Setup, { conversationId, reportItemId }: Research) => (await t.ada.call("panel.content", { conversationId, id: reportItemId as string })).content;
/** Asks the model for a place, and stays there as long as `work` takes. */
const asks = (t: Setup, work: (step: ResearchStep, run: Run) => Promise<void>) => {
  t.steps.work = async (run) => {
    for (const step of order) await run.piece(step, "1", ({ atModel }) => { t.begun.push(step); return atModel(async () => { await work(step, run); t.done.push(step); return step; }); });
    return { title: "On herons", summary: "They live by water.", report };
  };
};
const never = () => new Promise<void>(() => {});

describe("research that lasts", () => {
  it("goes on after a restart behind each of its pieces, and does none twice", async () => {
    const t = await setUp();
    let hold: string | undefined = order[1];
    t.during = (key) => (key === hold ? never() : Promise.resolve());
    // The last stop is behind the last piece, before the report is saved.
    const work = t.steps.work;
    t.steps.work = async (run) => {
      const result = await work(run);
      if (hold === "end") { t.begun.push("end"); await new Promise((_, reject) => { run.signal.addEventListener("abort", () => reject(run.signal.reason as Error)); }); }
      return result;
    };
    const { id } = await t.start();
    for (const next of ["outline", "write", "summary", "end", undefined]) {
      await t.begins(hold as string);
      hold = next;
      await t.restart();
    }
    const ended = await t.reaches(id, "finished");
    expect(t.done).toEqual(order);
    expect(await reportOf(t, ended)).toBe(report);
    expect(t.notices(ended.conversationId)).toHaveLength(2);
    expect(await t.ada.call("panel.list", { conversationId: ended.conversationId })).toHaveLength(1);
  }, 120_000);

  it("goes on after a pause behind each of its pieces, and does none twice", async () => {
    const t = await setUp();
    let hold: string | undefined;
    t.during = (key) => (key === hold ? never() : Promise.resolve());
    hold = order[0];
    const { id } = await t.start();
    for (const next of [...order.slice(1), undefined]) {
      await t.begins(hold as string);
      expect(await t.ada.call("research.pause", { id })).toMatchObject({ state: "paused", problem: "" });
      hold = next;
      t.research.tick();
      expect((await t.get(id)).state).toBe("paused");
      await t.ada.call("research.resume", { id });
    }
    expect(await reportOf(t, await t.reaches(id, "finished"))).toBe(report);
    expect(t.done).toEqual(order);
    await expect(t.ada.call("research.pause", { id })).rejects.toMatchObject({ code: "conflict" });
    await expect(t.ada.call("research.resume", { id })).rejects.toMatchObject({ code: "conflict" });
  });

  it("is taken up again when the database was away", async () => {
    const t = await setUp();
    let away = true;
    t.during = async (key) => { if (key === "outline" && away) throw new DatabaseError("away", "unreachable"); };
    const { id } = await t.start();
    await t.begins("outline");
    await rest();
    expect((await t.get(id)).state).toBe("running");
    // It waits for the next look, instead of trying again and again.
    expect(t.begun.filter((each) => each === "outline")).toHaveLength(1);
    away = false;
    t.research.tick();
    await t.reaches(id, "finished");
    expect(t.done).toEqual(order);
  });

  it("asks about the plan, and starts once", async () => {
    const t = await setUp();
    const { id, conversationId } = await t.start({ askFirst: undefined });
    expect(await t.reaches(id, "asking")).toMatchObject({ plan, position: null });
    expect(t.begun).toEqual([]);
    const changed = { ...plan, title: "Grey herons" };
    expect(await t.ada.call("research.answer", { id, plan: changed })).toMatchObject({ plan: changed });
    await expect(t.ada.call("research.answer", { id, plan })).rejects.toMatchObject({ code: "conflict", message: expect.stringMatching(/^(It has already started|That research has already ended)\.$/) as string });
    await t.reaches(id, "finished");
    expect(t.told()).toEqual([[conversationId, "The plan for your research is ready. Look at it and start."], [conversationId, "Your research report is ready."]]);
  });
  it("says that it has started to whoever presses Start a second time", async () => {
    const t = await setUp();
    t.during = never;
    const { id } = await t.start({ askFirst: true });
    await t.reaches(id, "asking");
    await t.ada.call("research.answer", { id, plan });
    await expect(t.ada.call("research.answer", { id, plan })).rejects.toMatchObject({ code: "conflict", message: "It has already started." });
  });

  it("makes a chat whose notices stand behind its beginning", async () => {
    const t = await setUp();
    const question = `Where do ${"grey ".repeat(20)}herons live?`;
    const { id, conversationId } = await t.start({ question });
    const ended = await t.reaches(id, "finished");
    const { events, conversation } = await t.ada.call("conversations.open", { id: conversationId });
    expect(events.map((event) => event.kind)).toEqual(["prefix", "notice", "notice"]);
    expect(conversation.title.length).toBeLessThanOrEqual(60);
    expect(question.startsWith(conversation.title.replace("…", ""))).toBe(true);
    const [, last] = t.notices(conversationId);
    expect(last?.label).toBe(`research:${id}`);
    for (const part of ["On herons", "They live by water.", "/web/report-1"]) expect(last?.text).toContain(part);
    expect(readFileSync(join(t.space.conversationFolder(conversationId), "web", "report-1.md"), "utf8")).toBe(report);
    // The model learns of it with the next message, and the beginning stays.
    await t.ada.say(conversationId, "And in winter?");
    expect(JSON.stringify(t.server.model.requests.at(-1)?.messages)).toContain("They live by water.");
    expect(t.space.conversations.path(conversationId).filter((event) => event.kind === "prefix")).toHaveLength(1);
    // A fork takes the report, not the research.
    const fork = await t.ada.call("conversations.fork", { id: conversationId });
    expect(await t.ada.call("panel.list", { conversationId: fork.id })).toHaveLength(1);
    expect((await t.ada.call("research.list", {})).map((each) => [each.id, each.reportItemId])).toEqual([[id, ended.reportItemId]]);
  });

  it("in an empty chat gives it the question as its title and keeps how it was set up, and leaves the title of another alone", async () => {
    const t = await setUp();
    const { id } = await t.ada.call("conversations.create", { kind: "chat", effort: "high", instructions: "Write in Norwegian.", web: true });
    await t.reaches((await t.start({ conversationId: id })).id, "finished");
    const { conversation } = await t.ada.call("conversations.open", { id });
    expect(conversation).toMatchObject({ title: "Where do herons live?", effort: "high", instructions: "Write in Norwegian.", web: "on" });
    expect(t.ada.events.some((event) => event.type === "conversation.changed" && event.conversation.id === id && event.conversation.title === "Where do herons live?")).toBe(true);
    await t.start({ conversationId: id, question: "And storks?" });
    expect((await t.ada.call("conversations.open", { id })).conversation.title).toBe("Where do herons live?");
  });

  it("ends with its chat", async () => {
    const t = await setUp();
    let aborted = false;
    t.during = (_key, run) => { run.signal.addEventListener("abort", () => { aborted = true; }); return never(); };
    const { conversationId } = await t.start();
    await t.begins("search");
    const next = await t.start();
    await t.ada.call("conversations.delete", { id: conversationId });
    expect(aborted).toBe(true);
    expect((await t.ada.call("research.list", {})).map((each) => each.id)).toEqual([next.id]);
    expect(t.space.db.all("SELECT * FROM research_pieces WHERE research_id <> ?", next.id)).toEqual([]);
    await t.reaches(next.id, "running");
    expect(t.server.log.filter((line) => line.startsWith("Research"))).toEqual([]);
  });

  it("is cancelled, or made to finish with what there is", async () => {
    const t = await setUp();
    const gate = door();
    const read: boolean[] = [];
    t.during = async (key, run) => { if (key === "search") { read.push(run.mayRead); await gate.passed; read.push(run.mayRead); } };
    const { id } = await t.start();
    await t.begins("search");
    await t.ada.call("research.finishNow", { id });
    gate.open();
    await t.reaches(id, "finished");
    expect(read).toEqual([true, false]);
    t.during = never;
    const other = await t.start();
    await t.reaches(other.id, "running");
    expect(await t.ada.call("research.cancel", { id: other.id })).toMatchObject({ state: "cancelled", endedAt: expect.any(String) as string });
    await expect(t.ada.call("research.cancel", { id: other.id })).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("whether research is offered", () => {
  const offered = async (steps: Steps | undefined, guarded = true) => {
    const made = { name: "made", create: (services: Services) => { researchOf(services).steps = steps; if (!guarded) webOf(services).guard = undefined; return {}; } };
    const server = await startTestServer({ features: [...featureModules, made] });
    running.push(server);
    const { features } = await (await server.administrator()).call("server.info", {});
    return features.includes("research");
  };
  const steps: Steps = { plan: async () => plan, work: async () => ({ title: "", summary: "", report: "" }) };
  it("only by a server that can do it and that protects what it reads", async () => {
    expect(await offered(undefined)).toBe(false);
    expect(await offered(steps, false)).toBe(false);
    expect(await offered(steps)).toBe(true);
  });
  it("with the limits that the interface names", () => {
    expect(sizeLimits).toEqual(Object.fromEntries(Object.entries(sizes).map(([size, { gaps: _gaps, ...limits }]) => [size, limits])));
  });
});

describe("whose turn it is", () => {
  it("one research of a person at a time, the others in order", async () => {
    const t = await setUp();
    const gate = door();
    t.during = () => gate.passed;
    const first = await t.start();
    await t.reaches(first.id, "running");
    const next = await t.start();
    expect(await t.reaches(next.id, "queued")).toMatchObject({ position: 1 });
    const last = await t.start();
    expect(await t.reaches(last.id, "queued")).toMatchObject({ position: 2 });
    await t.ada.call("research.cancel", { id: next.id });
    expect(await t.get(last.id)).toMatchObject({ state: "queued", position: 1 });
    gate.open();
    for (const { id } of [first, last]) await t.reaches(id, "finished");
    expect(t.done).toEqual([...order, ...order]);
  });

  it("a running job holds research back, and research a job", async () => {
    const t = await setUp({ script: () => ({ text: "word ".repeat(4000), delayMs: 20 }) });
    const { limits } = await t.ada.call("server.settings", {});
    await t.ada.confirmed("server.updateSettings", { limits: { ...limits, runningJobs: 1 } });
    const workspaceId = (await t.ada.call("workspaces.create", { name: "w", kind: "scratch" })).id;
    const job = () => t.ada.call("jobs.create", { prompt: "go", workspaceId, mode: "ask" });
    const stateOf = (id: string) => expect.poll(async () => (await t.ada.call("jobs.list", {})).find((each) => each.id === id)?.state, { timeout: 15_000 });
    const gate = door();
    t.during = () => gate.passed;
    const one = await job();
    await stateOf(one.id).toBe("running");
    const { id } = await t.start();
    expect(await t.reaches(id, "queued")).toMatchObject({ position: 1 });
    await t.ada.call("jobs.cancel", { id: one.id });
    await t.reaches(id, "running");
    const two = await job();
    t.server.core.services.jobs.tick();
    await stateOf(two.id).toBe("queued");
    gate.open();
    await t.reaches(id, "finished");
    await stateOf(two.id).toBe("running");
  }, 60_000);

  it("a chat is answered after one piece at most, and research waits 45 seconds behind its reply", async () => {
    const t = await setUp();
    const said: string[] = [];
    t.server.model.script = () => { said.push("chat"); return { text: "By the river." }; };
    const chat = (await t.ada.call("conversations.create", { kind: "chat" })).id;
    const gate = door();
    asks(t, async (step) => { said.push(step); if (step === "search") await gate.passed; });
    const { id } = await t.start();
    await expect.poll(() => said, { timeout: 15_000 }).toEqual(["search"]);
    await t.ada.call("conversations.send", { id: chat, text: "Where?" });
    await rest();
    expect(said).toEqual(["search"]);
    gate.open();
    await t.ada.settled(chat);
    await t.begins("read");
    t.later(45 * second - 1);
    await rest();
    expect(said).toEqual(["search", "chat"]);
    t.later(1);
    await t.reaches(id, "finished");
    expect(said).toEqual(["search", "chat", ...order.slice(1)]);
  });
  it("research steps back when a chat begins while it stands in the queue", async () => {
    const t = await setUp();
    const { engine, connections } = t.server.core.services;
    const chat = (await t.ada.call("conversations.create", { kind: "chat" })).id;
    const ref = engine.shownModel(t.space, chat);
    const model = await connections.resolve(t.space.id, ref);
    const gate = door();
    const held = engine.withModel(model, t.space, new AbortController().signal, () => gate.passed);
    asks(t, async () => {});
    await t.start();
    await t.begins("search");
    await rest();
    t.research.heard(t.space, chat);
    gate.open();
    await held;
    await rest();
    expect(t.done).toEqual([]);
    t.later(45 * second);
    await expect.poll(() => t.done, { timeout: 15_000 }).toEqual(order);
  });
  it("but no longer than 5 minutes for a chat that goes on and on", async () => {
    const t = await setUp();
    const chat = (await t.ada.call("conversations.create", { kind: "chat" })).id;
    const waits = vi.spyOn(t.research.clock, "until");
    asks(t, async () => {});
    t.research.heard(t.space, chat);
    const { id } = await t.start();
    await expect.poll(() => waits.mock.calls.length, { timeout: 15_000 }).toBe(1);
    for (let at = 0; at < 280; at += 40) { t.later(40 * second); t.research.heard(t.space, chat); await rest(); }
    t.later(20 * second - 1);
    await rest();
    expect(t.done).toEqual([]);
    const before = waits.mock.calls.length;
    t.later(1);
    await expect.poll(() => t.done[0], { timeout: 15_000 }).toBe("search");
    await expect.poll(() => waits.mock.calls.length, { timeout: 15_000 }).toBeGreaterThan(before);
    t.later(45 * second);
    await t.reaches(id, "finished");
    // The time it waited is not time it worked.
    expect(workedMs(t.space, id)).toBe(0);
  });

  it("research of two people takes turns piece by piece, and both come to their end", async () => {
    const t = await setUp();
    const bob = await member(t.server, t.ada);
    const turns: string[] = [];
    const left = new Map<string, number>();
    t.steps.work = async (run) => {
      const me = run.space.id;
      for (const step of order) {
        await run.piece(step, "1", ({ atModel }) => {
          left.set(me, (left.get(me) ?? order.length) - 1);
          const mine = left.get(me) as number;
          return atModel(async () => {
            turns.push(me);
            // Until the other one waits for its place too: whose turn is next shows only then.
            await vi.waitFor(() => { const other = [...left].find(([id]) => id !== me)?.[1]; if (other === undefined || (other > mine)) throw new Error("Not yet."); }, { timeout: 15_000, interval: 5 });
            await rest();
          });
        });
      }
      return { title: "", summary: "", report };
    };
    const hers = await t.start();
    const his = await t.start({}, bob);
    await t.reaches(hers.id, "finished");
    await t.reaches(his.id, "finished", bob);
    expect(turns).toEqual(order.flatMap(() => [turns[0], turns[1]]));
    expect(new Set(turns).size).toBe(2);
  });
});

describe("what gets in its way", () => {
  it("a model that does not answer is asked again three times, then the research waits for the person", async () => {
    const t = await setUp();
    const waits = vi.spyOn(t.research.clock, "until");
    let tries = 0, away = true;
    asks(t, async () => { tries++; t.at += second; if (away) throw new ModelError("unreachable", "away"); });
    const began = t.at;
    const { id, conversationId } = await t.start();
    for (const [index, wait] of [30 * second, 2 * minute, 10 * minute].entries()) {
      await expect.poll(() => waits.mock.calls.length, { timeout: 15_000 }).toBe(index + 1);
      expect(waits.mock.calls[index]?.[0]).toBe(t.at + wait);
      t.later(wait - 1);
      await rest();
      expect(tries).toBe(index + 1);
      t.later(1);
    }
    expect(await t.reaches(id, "paused")).toMatchObject({ problem: "The model did not answer. Continue when it runs." });
    expect(t.at - began).toBe(12.5 * minute + 4 * second);
    expect(t.told()).toEqual([[conversationId, "Your research is paused: The model did not answer. Continue when it runs."]]);
    await t.ada.call("research.resume", { id });
    await expect.poll(() => waits.mock.calls.length, { timeout: 15_000 }).toBe(4);
    away = false;
    t.later(30 * second);
    expect(await t.reaches(id, "finished")).toMatchObject({ problem: "" });
    // Every answer and the one try before them, but not the wait in between.
    expect(workedMs(t.space, id)).toBe((order.length + 1) * second);
  });
  it("counts only the time at work, stops reading at three quarters of it and writing at its end", async () => {
    const t = await setUp();
    const seen: [boolean, boolean][] = [];
    t.during = async (_key, run) => { t.at += 2.5 * minute; seen.push([run.mayRead, run.mayWrite]); };
    const { id } = await t.start();
    await t.reaches(id, "finished");
    expect(seen).toEqual([[true, true], [true, true], [false, true], [false, false], [false, false]]);
    expect(workedMs(t.space, id)).toBe(12.5 * minute);
  });
  it("switching the web off pauses it before the outline, and not afterwards", async () => {
    const t = await setUp();
    const off = () => t.ada.confirmed("web.saveSettings", { provider: "none", pages: false });
    t.during = async (key) => { if (key === "search") await off(); };
    const early = await t.start();
    expect(await t.reaches(early.id, "paused")).toMatchObject({ problem: "The administrator has switched the web off.", step: "search" });
    await expect(t.ada.call("research.resume", { id: early.id })).rejects.toMatchObject({ code: "refused" });
    await t.ada.confirmed("web.saveSettings", { provider: "wikipedia" });
    t.during = async (key) => { if (key === "outline") await off(); };
    await t.ada.call("research.resume", { id: early.id });
    await t.reaches(early.id, "finished");
  });
  it("a disk without room pauses it with the reason", async () => {
    const t = await setUp();
    vi.spyOn(t.server.core.services.disk, "ensureRoom").mockRejectedValue(new UserError("unavailable", "The disk is full."));
    const { id } = await t.start();
    expect(await t.reaches(id, "paused")).toMatchObject({ problem: "The disk is full." });
  });
  it("a step says why it cannot go on, and a mistake of the server stays in its log", async () => {
    const t = await setUp();
    let error: Error = new UserError("unavailable", "None of the pages found could be read.");
    t.during = async (key) => { if (key === "outline") throw error; };
    const { id, conversationId } = await t.start();
    expect(await t.reaches(id, "failed")).toMatchObject({ problem: "None of the pages found could be read.", endedAt: expect.any(String) as string });
    error = new Error("zebra");
    await t.ada.call("research.resume", { id });
    await expect.poll(async () => (await t.get(id)).problem, { timeout: 15_000 }).toBe("Something went wrong inside the server.");
    expect(t.server.log.some((line) => line.includes("zebra"))).toBe(true);
    expect(JSON.stringify(t.notices(conversationId))).not.toContain("zebra");
    expect(t.done).toEqual(["search", "read"]);
  });

  it("is refused where it cannot run", async () => {
    const t = await setUp();
    const refused = (change: Partial<Params<"research.start">>, code: string) => expect(t.start(change)).rejects.toMatchObject({ code });
    const incognito = (await t.ada.call("conversations.create", { kind: "chat", incognito: true })).id;
    const workspaceId = (await t.ada.call("workspaces.create", { name: "w", kind: "scratch" })).id;
    const agent = (await t.ada.call("conversations.create", { kind: "agent", workspaceId })).id;
    for (const conversationId of [incognito, agent]) await refused({ conversationId }, "invalid");
    await refused({ question: "      " }, "invalid");
    await refused({ useProject: true }, "invalid");
    await t.ada.confirmed("web.saveSettings", { provider: "none", pages: true });
    await refused({}, "refused");
    await t.ada.confirmed("web.saveSettings", { provider: "wikipedia" });
    t.research.steps = undefined;
    await refused({}, "unavailable");
    expect(await t.ada.call("research.list", {})).toEqual([]);
  });
  it("needs a model with room for it", async () => {
    const t = await setUp();
    const { connections } = t.server.core.services;
    const [connection] = await t.ada.call("models.connections", {});
    const ref = { connectionId: connection?.id as string, model: "fake-model" };
    connections.setLength(t.space.id, ref, 8191);
    await expect(t.start()).rejects.toMatchObject({ message: "Research needs a model that is loaded with at least 8,192 tokens." });
    connections.setLength(t.space.id, ref, 8192);
    await t.reaches((await t.start()).id, "finished");
  });
});

it("nobody reaches the research of another person", async () => {
  const t = await setUp();
  const bob = await member(t.server, t.ada);
  const projectId = (await t.ada.call("projects.create", { name: "Hers" })).id;
  const { id, conversationId } = await t.start({ askFirst: true });
  await t.reaches(id, "asking");
  const seen = bob.events.length;
  const missing = { code: "not-found" };
  for (const method of ["get", "pause", "resume", "finishNow", "cancel"] as const) await expect(bob.call(`research.${method}`, { id }), method).rejects.toMatchObject(missing);
  await expect(bob.call("research.answer", { id, plan })).rejects.toMatchObject(missing);
  await expect(t.start({ conversationId }, bob)).rejects.toMatchObject(missing);
  await expect(t.start({ projectId }, bob)).rejects.toMatchObject(missing);
  expect(await bob.call("research.list", {})).toEqual([]);
  expect(bob.events.slice(seen).filter((event) => event.type === "research.changed")).toEqual([]);
  expect((await t.get(id)).state).toBe("asking");
});
