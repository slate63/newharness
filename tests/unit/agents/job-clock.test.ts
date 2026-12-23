import type { PushedEvent } from "../../../packages/protocol/src/index.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Script } from "../../fixtures/fake-model.ts";
import { Jobs } from "../../../packages/core/src/jobs/jobs.ts";
import { DatabaseError } from "../../../packages/core/src/storage/database.ts";
import { createHarness } from "../../fixtures/harness.ts";

const minute = 60_000;
const hour = 60 * minute;
const asks = { calls: [{ name: "ask_user", args: { question: "Blue or red?" } }] };
/** An answer that goes on for longer than a test takes, and that can be stopped at any moment. */
const working = { text: "Still at it. ".repeat(3000), delayMs: 20 };
const tooLong = "Stopped at its time limit of 60 minutes. Resume it to go on.";

const open: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });

/** Jobs on a scripted model, with a clock that only the test moves. */
async function setUp(script: Script) {
  let jobs: Jobs | undefined;
  let at = Date.parse("2026-12-21T22:00:00Z");
  const h = await createHarness(script, {
    recorded: (space, id, event) => jobs?.recorded(space, id, event),
    waiting: (space, id, pending) => jobs?.waiting(space, id, pending) ?? false,
  });
  const pushed: PushedEvent[] = [];
  const start = () => {
    jobs = new Jobs({
      spaces: h.spaces, engine: h.engine, userIds: () => ["ada"], push: (_user, event) => pushed.push(event), log: (line) => h.log.push(line), clock: () => at,
      settings: () => ({ limits: { turns: 40, minutes: 240, runningJobs: 1 } }) as never, workspaceExists: () => true, place: () => ({ host: "fake:1", most: 1 }),
      createConversation: (space, input) => h.create({ kind: "agent", workspaceId: input.workspaceId, window: "agent", mode: input.mode }, space),
    });
    jobs.start();
    return jobs;
  };
  start();
  const now = () => { if (!jobs) throw new Error("No jobs."); return jobs; };
  const state = (id: string) => now().get(h.ada, id).state;
  const body = (id: string) => JSON.parse(String(h.ada.db.get("SELECT body FROM jobs WHERE id = ?", id)?.body)) as Record<string, unknown>;
  const until = (id: string, wanted: string) => expect.poll(() => state(id), { timeout: 10_000 }).toBe(wanted);
  /** The model has been asked this many times, so the job is at work and not only marked so. */
  const asked = (times: number) => expect.poll(() => h.model.requests.length, { timeout: 10_000 }).toBe(times);
  open.push(async () => { now().close(); await h.engine.stopAll(); });
  return {
    h, pushed, state, body, until, asked, jobs: now,
    create: (minutes = 60) => now().create(h.ada, { kind: "agent", prompt: "Paint it", workspaceId: "w", mode: "ask", limits: { minutes } }),
    later: (ms: number) => { at += ms; now().tick(); },
    answer: (conversationId: string) => {
      const request = h.engine.view(h.ada, conversationId).pending[0];
      if (!request) throw new Error("Nothing was asked.");
      h.engine.answer(h.ada, conversationId, request.id, { kind: "question", text: "Blue" });
    },
    restart: async (conversationId: string) => { now().close(); await h.engine.stop(conversationId); start(); },
  };
}

describe("the time limit of a job", () => {
  it("does not count five hours of waiting for a person", async () => {
    const t = await setUp((_request, index) => (index === 0 ? asks : working));
    const job = t.create();
    await t.until(job.id, "waiting_answer");
    t.later(5 * hour);
    expect(t.state(job.id)).toBe("waiting_answer");
    t.answer(job.conversationId);
    await t.until(job.id, "running");
    await t.asked(2);
    t.later(59 * minute);
    expect(t.state(job.id)).toBe("running");
    t.later(minute);
    await t.until(job.id, "failed");
    expect(t.jobs().get(t.h.ada, job.id).problem).toBe(tooLong);
  });

  it("counts the work before and after a question together", async () => {
    const t = await setUp((_request, index) => (index === 0 ? { ...asks, delayMs: 1000 } : working));
    const job = t.create();
    await t.asked(1);
    t.later(40 * minute);
    await t.until(job.id, "waiting_answer");
    t.answer(job.conversationId);
    await t.until(job.id, "running");
    await t.asked(2);
    t.later(19 * minute);
    expect(t.state(job.id)).toBe("running");
    t.later(minute);
    await t.until(job.id, "failed");
  });

  it("stands still while the job is paused", async () => {
    const t = await setUp(() => working);
    const job = t.create();
    await t.asked(1);
    t.later(40.5 * minute);
    await t.jobs().pause(t.h.ada, job.id);
    expect(t.body(job.id).spentMs).toBe(40.5 * minute);
    t.later(3 * hour);
    expect(t.state(job.id)).toBe("paused");
    expect(t.body(job.id).spentMs).toBe(40.5 * minute);
  });

  it("stops 20 minutes after a restart when 40 of 60 were used", async () => {
    const t = await setUp(() => working);
    const job = t.create();
    await t.asked(1);
    t.later(40 * minute);
    await t.restart(job.conversationId);
    await t.until(job.id, "running");
    await t.asked(2);
    t.later(19 * minute);
    expect(t.state(job.id)).toBe("running");
    t.later(minute);
    await t.until(job.id, "failed");
    expect(t.jobs().get(t.h.ada, job.id).problem).toBe(tooLong);
  });

  it("keeps what was used while the database is away", async () => {
    const t = await setUp(() => working);
    const job = t.create();
    await t.asked(1);
    t.later(40.5 * minute);
    const away = vi.spyOn(t.h.ada.db, "transaction").mockImplementation(() => { throw new DatabaseError("The connection to the database was lost.", "unreachable"); });
    await expect(t.jobs().pause(t.h.ada, job.id)).rejects.toThrow("The connection");
    away.mockRestore();
    t.later(5 * minute);
    expect(t.state(job.id)).toBe("paused");
    expect(t.body(job.id).spentMs).toBe(40.5 * minute);
  });

  it("gives 60 minutes again when a person resumes the job", async () => {
    const t = await setUp(() => working);
    const job = t.create();
    await t.asked(1);
    t.later(hour);
    await t.until(job.id, "failed");
    t.jobs().resume(t.h.ada, job.id);
    await t.until(job.id, "running");
    await t.asked(2);
    t.later(59 * minute);
    expect(t.state(job.id)).toBe("running");
    t.later(minute);
    await t.until(job.id, "failed");
  });

  it("stops a job by itself when the rest of its time is over", async () => {
    const t = await setUp(() => working);
    const job = t.create(1);
    await t.asked(1);
    t.jobs().close();
    await t.h.engine.stop(job.conversationId);
    t.h.ada.db.run("UPDATE jobs SET body = ? WHERE id = ?", JSON.stringify({ ...t.body(job.id), spentMs: minute - 300 }), job.id);
    await t.restart(job.conversationId);
    await t.until(job.id, "failed");
    expect(t.jobs().get(t.h.ada, job.id).problem).toBe("Stopped at its time limit of 1 minutes. Resume it to go on.");
  });

  it("begins at nothing for a job stored without the time it has used", async () => {
    const t = await setUp(() => working);
    const job = t.create();
    await t.asked(1);
    t.jobs().close();
    await t.h.engine.stop(job.conversationId);
    const { spentMs: _spent, ...old } = t.body(job.id);
    t.h.ada.db.run("UPDATE jobs SET body = ? WHERE id = ?", JSON.stringify(old), job.id);
    await t.restart(job.conversationId);
    await t.until(job.id, "running");
    await t.asked(2);
    t.later(59 * minute);
    expect(t.state(job.id)).toBe("running");
    t.later(minute);
    await t.until(job.id, "failed");
  });

  it("is written once a minute, and at no other time while the job works", async () => {
    const t = await setUp(() => working);
    const job = t.create();
    await t.asked(1);
    t.later(50_000);
    expect(t.body(job.id).spentMs).toBe(0);
    t.later(10_000);
    expect(t.body(job.id).spentMs).toBe(minute);
    t.later(50_000);
    expect(t.body(job.id).spentMs).toBe(minute);
  });

  it("is never sent", async () => {
    const t = await setUp((_request, index) => (index === 0 ? asks : { text: "Done." }));
    const job = t.create();
    await t.until(job.id, "waiting_answer");
    t.answer(job.conversationId);
    await t.until(job.id, "finished");
    expect(t.body(job.id)).toHaveProperty("spentMs");
    expect(t.pushed.some((event) => event.type === "job.changed")).toBe(true);
    expect(JSON.stringify([t.pushed, t.jobs().list(t.h.ada), t.jobs().get(t.h.ada, job.id)])).not.toContain("spentMs");
  });
});
