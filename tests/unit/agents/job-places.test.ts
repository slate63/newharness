import type { ModelRef } from "../../../packages/protocol/src/index.ts";
import { afterEach, describe, expect, it } from "vitest";
import { Jobs, placeOn } from "../../../packages/core/src/jobs/jobs.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { createHarness } from "../../fixtures/harness.ts";

/** An answer that goes on for longer than a test takes, and that can be stopped at any moment. */
const working = { text: "Still at it. ".repeat(3000), delayMs: 20 };
const usual = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };

const open: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of open.splice(0)) await close(); });

/** Two people's jobs on a scripted model whose every answer takes long. Its first connection leads to the host `fake:1`. */
async function setUp({ atOnce = 1, runningJobs = 2 } = {}) {
  const h = await createHarness(() => working);
  const ben = h.spaces.get("ben");
  const { id, name, kind, address } = h.connection;
  const together = (requestsAtOnce: number) => h.connections.save("ada", "shared", { id, name, kind, address, enabled: true, custom: { ...usual, requestsAtOnce } });
  together(atOnce);
  const make = () => new Jobs({
    spaces: h.spaces, engine: h.engine, userIds: () => ["ada", "ben"], push: () => undefined, log: (line) => h.log.push(line),
    settings: () => ({ limits: { turns: 40, minutes: 240, runningJobs } }) as never, workspaceExists: () => true, place: placeOn(h.connections),
    createConversation: (space, input) => h.create({ kind: "agent", workspaceId: input.workspaceId, window: "agent", mode: input.mode, model: input.model ?? h.ref }, space),
  });
  let jobs = make();
  jobs.start();
  open.push(async () => { jobs.close(); await h.engine.stopAll(); });
  return {
    h, ben, together,
    /** Another connection, and its model. */
    connect: async (to: string, requestsAtOnce = 1): Promise<ModelRef> => {
      const connection = h.connections.save("ada", "shared", { name: to, kind: "llamacpp", address: to, enabled: true, custom: { ...usual, requestsAtOnce } });
      await h.connections.refresh("ada", connection.id);
      return { connectionId: connection.id, model: "fake-model" };
    },
    create: (title: string, model?: ModelRef, space: UserSpace = h.ada) => jobs.create(space, { kind: "agent", prompt: title, title, workspaceId: "w", mode: "ask", model }),
    cancel: (job: { id: string }, space: UserSpace = h.ada) => jobs.cancel(space, job.id),
    get: (job: { id: string }) => jobs.get(h.ada, job.id),
    tick: () => jobs.tick(),
    /** The model has been asked this many times, so the jobs are at work and not only marked so. */
    asked: (times: number) => expect.poll(() => h.model.requests.length, { timeout: 10_000 }).toBe(times),
    /** The titles of all jobs in this state. */
    all: (state: string) => [h.ada, ben].flatMap((space) => jobs.list(space)).filter((job) => job.state === state).map((job) => job.title).sort(),
    /** Stops the server's part of the jobs, changes what is stored, and begins again. */
    restart: async (change: () => void) => { jobs.close(); for (const job of jobs.list(h.ada)) await h.engine.stop(job.conversationId); change(); jobs = make(); jobs.start(); },
  };
}

describe("jobs on one model program", () => {
  it("run one after the other when it takes one request at once", async () => {
    const t = await setUp();
    const first = t.create("first");
    t.create("second");
    expect([t.all("running"), t.all("queued")]).toEqual([["first"], ["second"]]);
    await t.cancel(first);
    expect(t.all("running")).toEqual(["second"]);
  });

  it("run side by side when it takes two", async () => {
    const t = await setUp({ atOnce: 2 });
    t.create("first");
    t.create("second");
    expect(t.all("running")).toEqual(["first", "second"]);
    await t.asked(2);
    expect(t.h.model.working).toHaveLength(2);
  });

  it("are never more than one person may run", async () => {
    const t = await setUp({ atOnce: 4 });
    for (const title of ["first", "second", "third"]) t.create(title);
    expect([t.all("running"), t.all("queued")]).toEqual([["first", "second"], ["third"]]);
  });

  it("fill all the places that become free at the same time", async () => {
    const t = await setUp({ runningJobs: 3 });
    for (const title of ["first", "second", "third"]) t.create(title);
    expect(t.all("running")).toEqual(["first"]);
    t.together(3);
    t.tick();
    expect(t.all("running")).toEqual(["first", "second", "third"]);
  });

  it("go on when it is set to take fewer, and only new ones wait", async () => {
    const t = await setUp({ atOnce: 2 });
    const first = t.create("first");
    t.create("second");
    t.create("third");
    t.together(1);
    t.tick();
    expect(t.all("running")).toEqual(["first", "second"]);
    await t.cancel(first);
    expect([t.all("running"), t.all("queued")]).toEqual([["second"], ["third"]]);
  });

  it("count together when two connections lead to it, and the smaller number holds", async () => {
    const t = await setUp({ runningJobs: 3 });
    const other = await t.connect("http://fake:1/other", 3);
    t.create("first", other);
    t.create("second");
    t.create("third", other);
    // The third would fit by its own connection, but the second is in front of it.
    expect([t.all("running"), t.all("queued")]).toEqual([["first"], ["second", "third"]]);
    t.together(3);
    t.tick();
    expect(t.all("running")).toEqual(["first", "second", "third"]);
  });

  it("wait for a running one whose connection allows fewer, also when their own allows more", async () => {
    const t = await setUp();
    const other = await t.connect("http://fake:1/other", 3);
    t.create("first");
    t.create("second", other);
    expect([t.all("running"), t.all("queued")]).toEqual([["first"], ["second"]]);
  });

  it("give no second place to one person while another waits", async () => {
    const t = await setUp({ atOnce: 2 });
    const first = t.create("ada 1");
    const bens = t.create("ben 1", undefined, t.ben);
    t.create("ada 2");
    expect([t.all("running"), t.all("queued")]).toEqual([["ada 1"], ["ada 2", "ben 1"]]);
    await t.cancel(first);
    expect([t.all("running"), t.all("queued")]).toEqual([["ben 1"], ["ada 2"]]);
    await t.cancel(bens, t.ben);
    expect(t.all("running")).toEqual(["ada 2"]);
  });
});

describe("the queue of jobs", () => {
  it("is not held back by a job whose model program is busy", async () => {
    const t = await setUp();
    const other = await t.connect("http://other:1");
    t.create("first");
    t.create("second");
    t.create("elsewhere", other);
    expect([t.all("running"), t.all("queued")]).toEqual([["elsewhere", "first"], ["second"]]);
  });

  it("is not held up by a job whose connection was deleted: it fails with its reason", async () => {
    const t = await setUp({ runningJobs: 1 });
    const other = await t.connect("http://other:1");
    const first = t.create("first");
    const lost = t.create("lost", other);
    t.create("next");
    t.h.connections.delete("ada", other.connectionId);
    await t.cancel(first);
    await expect.poll(() => t.get(lost).state, { timeout: 10_000 }).toBe("failed");
    expect(t.get(lost).problem).toMatch(/model connection/i);
    expect(t.all("running")).toEqual(["next"]);
  });

  it("takes a job stored by an earlier version, goes by its model and never sends the old key", async () => {
    const t = await setUp();
    const other = await t.connect("http://other:1");
    t.create("first");
    const old = t.create("old", other);
    await t.asked(2);
    await t.restart(() => {
      const stored = JSON.parse(String(t.h.ada.db.get("SELECT body FROM jobs WHERE id = ?", old.id)?.body)) as object;
      t.h.ada.db.run("UPDATE jobs SET body = ? WHERE id = ?", JSON.stringify({ ...stored, modelKey: "http://fake:1" }), old.id);
    });
    expect(t.all("running")).toEqual(["first", "old"]);
    expect(t.get(old)).not.toHaveProperty("modelKey");
  });
});

describe("the place of a job", () => {
  it("goes by the model of the conversation it is handed, and changes nothing that is stored", async () => {
    const t = await setUp({ atOnce: 2 });
    const other = await t.connect("http://other:1", 3);
    const place = placeOn(t.h.connections);
    const conversation = t.h.create({ kind: "agent", workspaceId: "w" });
    expect(place(t.h.ada, conversation)).toEqual({ host: "fake:1", most: 2 });
    expect(place(t.h.ada, { ...conversation, model: other })).toEqual({ host: "other:1", most: 3 });
    expect(t.h.ada.conversation(conversation.id).model).toEqual(t.h.ref);
  });

  it("is none once the connection is gone", async () => {
    const t = await setUp();
    const conversation = t.h.create();
    t.h.connections.delete("ada", t.h.connection.id);
    expect(placeOn(t.h.connections)(t.h.ada, conversation)).toBeUndefined();
  });
});
