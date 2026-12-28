/**
 * A real server with its database.
 * @module-tag slow
 */
import { afterEach, describe, expect, it } from "vitest";
import { featureModules } from "../../../packages/core/src/features.ts";
import { factoryStore, type StoredOrder } from "../../../packages/core/src/factory/store.ts";
import type { JobOwner, NewJob } from "../../../packages/core/src/jobs/jobs.ts";
import type { LineSettings, OrderState } from "../../../packages/protocol/src/index.ts";
import type { FakeReply, FakeRequest, Script } from "../../fixtures/fake-model.ts";
import { isHelper } from "../../fixtures/leaving.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

const settings: LineSettings = {
  checks: [], tests: { all: "test {report}", one: "test {file} {report}", minutes: 5 }, testFiles: ["**/*.test.ts"], locked: [],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};

describe("the store of lines and work orders", () => {
  async function begin() {
    const server = await startTestServer();
    running.push(server);
    const ada = await server.administrator();
    const { services } = server.core;
    const space = services.spaces.get((await ada.call("server.info", {})).user.id), kept = factoryStore(services);
    const workspace = async (name: string) => (await ada.call("workspaces.create", { name, kind: "scratch" })).id;
    const fields = (workspaceId: string) => ({ workspaceId, name: "Garden", base: "main", settings, on: false, problem: "", tried: null, packages: null });
    const line = kept.saveLine(space, fields(await workspace("Garden")));
    const order = (title = "It breaks") => kept.create(space, { lineId: line.id, title, report: "It breaks when it rains." });
    /** Takes an order through these states, one after the other. */
    const through = ({ id }: StoredOrder, ...states: OrderState[]) => { for (const state of states) kept.change(space, id, { state }); return kept.order(space, id); };
    return { ada, space, kept, workspace, fields, line, order, through };
  }

  it("changes an order together with its log, and a refused change leaves both as they were", async () => {
    const { ada, space, kept, line, order } = await begin();
    const [first, second] = [order(), order("Another")];
    expect([first, second]).toMatchObject([{ number: 1, version: 1, lineId: line.id, state: "brief", title: "It breaks", workspaceId: null }, { number: 2, title: "Another" }]);
    expect(kept.log(space, first.id)).toMatchObject([{ seq: 1, state: "brief", reason: "" }]);

    expect(kept.change(space, first.id, { state: "approve", reason: "Written", conversationId: "talk" })).toMatchObject({ version: 2, state: "approve", reason: "Written", report: first.report, createdAt: first.createdAt });
    // Without a new state only what comes with a line for the log is written there.
    kept.change(space, first.id, { workspaceId: "copy" });
    kept.change(space, first.id, { title: "It leaks" }, { reason: "Another title" });
    const before = kept.order(space, first.id), log = kept.log(space, first.id);
    expect(before).toMatchObject({ version: 4, state: "approve", title: "It leaks", workspaceId: "copy" });
    expect(kept.at(space, "copy")).toEqual(before);
    expect(log).toMatchObject([{ seq: 1, state: "brief" }, { seq: 2, state: "approve", reason: "Written", conversationId: "talk" }, { seq: 3, state: "approve", reason: "Another title" }]);

    for (const state of ["ready", "approve"] as const) expect(() => kept.change(space, first.id, { state, title: "No" }, { reason: "No" })).toThrow("This work order is in another state now. Look again.");
    expect([kept.order(space, first.id), kept.log(space, first.id)]).toEqual([before, log]);
    expect(kept.order(space, second.id)).toEqual(second);
    await expect.poll(() => ada.events.some((event) => event.type === "factory.changed")).toBe(true);
  });

  it("keeps how the tests went beside an order, which stays as it was", async () => {
    const { space, kept, order } = await begin();
    const made = order(), tests = [{ key: "a.test.ts\n\nadds", passed: 2, failed: 0, skipped: 0 }];
    expect(kept.tests(space, made.id)).toBeNull();
    kept.keepTests(space, made.id, tests);
    expect([kept.tests(space, made.id), kept.order(space, made.id)]).toEqual([tests, made]);
    expect(() => kept.tests(space, "gone")).toThrow("That work order no longer exists.");
    expect(() => kept.keepTests(space, "gone", tests)).toThrow("That work order no longer exists.");
  });

  it("has one line for a workspace, and does not make a deleted one again", async () => {
    const { space, kept, line, fields, workspace } = await begin();
    expect(kept.saveLine(space, { ...line, name: "Shed", on: true })).toEqual({ ...line, version: 2, name: "Shed", on: true });
    expect(() => kept.saveLine(space, fields(line.workspaceId))).toThrow("This workspace has a line already.");
    const other = kept.saveLine(space, fields(await workspace("Pond")));
    expect(() => kept.saveLine(space, { ...other, workspaceId: line.workspaceId })).toThrow("This workspace has a line already.");
    kept.deleteLine(space, other.id);
    expect(() => kept.saveLine(space, other)).toThrow("That line no longer exists.");
    expect(() => kept.deleteLine(space, other.id)).toThrow("That line no longer exists.");
    expect(kept.lines(space).map(({ id }) => id)).toEqual([line.id]);
  });

  it("deletes an order only once it is turned down, and a line only while none of its orders is being built", async () => {
    const { ada, space, kept, line, order, through } = await begin();
    const [done, built] = [order(), order()];
    await expect(ada.call("factory.deleteOrder", { id: done.id })).rejects.toMatchObject({ code: "conflict", message: "Turn this work order down first." });
    through(done, "turned-down");
    await ada.call("factory.deleteOrder", { id: done.id });
    expect([kept.orders(space).map(({ id }) => id), kept.log(space, done.id)]).toEqual([[built.id], []]);
    expect(() => kept.deleteOrder(space, done.id)).toThrow("That work order no longer exists.");

    through(built, "approve", "waiting", "reproduce");
    await expect(ada.call("factory.deleteLine", { id: line.id })).rejects.toMatchObject({ code: "conflict", message: "A work order of this line is being built. Turn it down first." });
    through(built, "turned-down");
    await ada.call("factory.deleteLine", { id: line.id });
    expect([kept.lines(space), kept.orders(space), kept.log(space, built.id)]).toEqual([[], [], []]);
  });

  it("keeps the workspaces of an order that is being built from being deleted", async () => {
    const { ada, space, kept, workspace, line, order, through } = await begin();
    const [copy, clean, free] = [await workspace("Copy"), await workspace("Clean"), await workspace("Free")];
    const { id } = through(order(), "approve", "waiting");
    kept.change(space, id, { state: "reproduce", workspaceId: copy, cleanId: clean });
    const refused = { code: "conflict", message: "A work order is being built with this workspace. Turn it down first." };
    for (const each of [line.workspaceId, copy, clean]) await expect(ada.call("workspaces.delete", { id: each })).rejects.toMatchObject(refused);
    await ada.call("workspaces.delete", { id: free });
    // While it asks for something no step is at work.
    kept.change(space, id, { asks: { kind: "cannot-now", text: "Busy." } });
    await ada.call("workspaces.delete", { id: clean });
    kept.change(space, id, { asks: null });
    await expect(ada.call("workspaces.delete", { id: copy })).rejects.toMatchObject(refused);
    kept.change(space, id, { state: "turned-down" });
    await ada.call("workspaces.delete", { id: copy });
    await ada.call("workspaces.delete", { id: line.workspaceId });
    expect([kept.lines(space), kept.orders(space)]).toEqual([[], []]);
  });
});

describe("a job that belongs to a feature", () => {
  const owner: JobOwner = { feature: "test-line", id: "quokka-order", step: "repair:1" };
  const nobodyAnswers = "Nobody is there to answer. Take the simplest meaning and say so.", nobodyAllows = "Nobody is there to allow this.";
  const belongs = { code: "refused", message: "This belongs to a work order. Go on from there." };
  /** How many calls have a result by now. */
  const done = (request: FakeRequest) => request.messages.filter((message) => message.role === "tool").length;
  const asks: FakeReply = { calls: [{ name: "ask_user", args: { question: "Red or blue?" } }] };
  const slow: Script = () => ({ text: "word ".repeat(2000), delayMs: 20 });

  /** A server with one more feature, which owns jobs and notes what it hears. */
  async function begin(options: Parameters<typeof startTestServer>[0] = {}, fails = false) {
    const heard: { title: string; state: string; written: string; owner: JobOwner }[] = [];
    const server = await startTestServer({
      ...options,
      features: [...featureModules, { name: "test-line", create: ({ jobs }) => {
        jobs.owners.set("test-line", { ended: (space, job, its, state) => { heard.push({ title: job.title, state, written: jobs.get(space, job.id).state, owner: its }); if (fails) throw new Error("The owner failed."); } });
        return {};
      } }],
    });
    running.push(server);
    return { server, heard, services: server.core.services };
  }
  async function work(options?: Parameters<typeof begin>[0], fails?: boolean) {
    const begun = await begin(options, fails), { server, services: { spaces, jobs } } = begun;
    const ada = await server.administrator(), userId = (await ada.call("server.info", {})).user.id, space = spaces.get(userId);
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
    const create = (title: string, extra: Partial<NewJob> = {}) => jobs.create(space, { kind: "agent", prompt: "Mend it", title, workspaceId, mode: "ask", ...extra });
    const becomes = (id: string, state: string) => expect.poll(() => jobs.get(space, id).state).toBe(state);
    /** Titles of the jobs that the person was told of. */
    const told = () => ada.events.flatMap((event) => (event.type === "notification" && event.kind === "job" ? [event.title] : []));
    const results = (id: string) => space.storeFor(id).path(id).flatMap((event) => (event.kind === "tool" ? [event.body] : []));
    return { ...begun, ada, userId, space, jobs, create, becomes, told, results };
  }

  it("tells the feature once that it has finished and the person nothing, and one without an owner tells the person", async () => {
    const { ada, heard, create, becomes, told } = await work();
    const owned = create("Owned", { owner });
    await becomes(owned.id, "finished");
    // Its end comes after that of the other, so whatever was to be told of that is told by now.
    const plain = create("Plain");
    await becomes(plain.id, "finished");
    await expect.poll(told).toEqual(["Plain"]);
    expect(heard).toEqual([{ title: "Owned", state: "finished", written: "finished", owner }]);
    // Whom it belongs to is nobody else's business.
    const sent = JSON.stringify([owned, await ada.call("jobs.list", {}), await ada.call("jobs.follow", { id: owned.id, afterSeq: -1 }), ada.events]);
    expect(sent).toContain(owned.id);
    expect(sent).not.toContain(owner.id);
  });

  it("tells the feature once that it was cancelled, and the next job runs", async () => {
    const { server, ada, heard, create, becomes, told } = await work({ script: slow });
    const owned = create("Owned", { owner });
    await expect.poll(() => server.model.working.length).toBe(1);
    await ada.call("jobs.cancel", { id: owned.id });
    server.model.script = () => ({ text: "Done." });
    const plain = create("Plain");
    await becomes(plain.id, "finished");
    await expect.poll(told).toEqual(["Plain"]);
    expect(heard).toEqual([{ title: "Owned", state: "cancelled", written: "cancelled", owner }]);
  });

  it("goes on with the queue when the feature fails, and writes that down", async () => {
    const { server, heard, create, becomes, told } = await work({}, true);
    const [owned, plain] = [create("Owned", { owner }), create("Plain")];
    await becomes(owned.id, "finished");
    await becomes(plain.id, "finished");
    await expect.poll(told).toEqual(["Plain"]);
    expect(heard).toHaveLength(1);
    expect(server.log.join("\n")).toContain(`Job ${owned.id}: Error: The owner failed.`);
  });

  it("waits for nobody while it works, and neither do its helpers, but asks a person who writes there afterwards", async () => {
    const write = { name: "write", args: { path: "a.txt", content: "a" } };
    const { server, ada, heard, create, becomes, results } = await work({ script: (request) => {
      if (isHelper(request)) return done(request) ? { text: "Built." } : { calls: [write] };
      return [{ calls: [...(asks.calls ?? []), write] }, undefined, { calls: [{ name: "delegate", args: { tasks: [{ id: "a", helper: "builder", task: "build", files: ["a.txt"] }] } }] }][done(request)] ?? { text: "Done." };
    } });
    const owned = create("Owned", { owner });
    await becomes(owned.id, "finished");
    expect(results(owned.conversationId)).toMatchObject([
      { name: "ask_user", ok: true, text: nobodyAnswers }, { name: "write", ok: false, text: expect.stringContaining(nobodyAllows) }, { name: "delegate" },
    ]);
    const helper = server.model.requests.filter(isHelper);
    expect(helper).toHaveLength(2);
    expect(JSON.stringify(helper[1]?.messages)).toContain(nobodyAllows);
    expect(ada.events.filter((event) => event.type === "notification")).toEqual([]);
    expect(heard).toHaveLength(1);

    server.model.script = () => asks;
    await ada.call("conversations.send", { id: owned.conversationId, text: "And now?" });
    await expect.poll(async () => (await ada.call("conversations.open", { id: owned.conversationId })).pending).toMatchObject([{ kind: "question", question: "Red or blue?" }]);
  });

  it("only proposes what is to be remembered, also when the person switched approval off", async () => {
    // The model notes what its task says.
    const { ada, create, becomes } = await work({ script: (request) => (done(request) ? { text: "Done." } : { calls: [{ name: "note", args: { text: `The user keeps ${JSON.stringify(request.messages).includes("Keep quokkas") ? "quokkas" : "herons"}.`, scope: "everywhere" } }] }) });
    await ada.call("settings.update", { memory: { enabled: true, approval: false } });
    const [owned, plain] = [create("Owned", { owner, prompt: "Keep quokkas" }), create("Plain", { prompt: "Keep herons" })];
    await becomes(owned.id, "finished");
    await becomes(plain.id, "finished");
    expect((await ada.call("memory.list", {})).map(({ text }) => text)).toEqual(["The user keeps herons."]);
    expect((await ada.call("memory.proposals", {})).map(({ text }) => text)).toEqual(["The user keeps quokkas."]);
  });

  it("can be paused and resumed by nobody, while any other goes on when the person says so", async () => {
    // One step is all it may take, so it is paused after its first call.
    const { server, ada, heard, create, becomes, told, jobs, space } = await work({ script: () => ({ calls: [{ name: "search", args: { mode: "names", pattern: "quokka" } }] }) });
    const limits = { turns: 1 };
    const [owned, plain] = [create("Owned", { owner, limits }), create("Plain", { limits })];
    await becomes(owned.id, "paused");
    await becomes(plain.id, "paused");
    expect(heard).toMatchObject([{ title: "Owned", state: "paused" }]);
    await expect.poll(told).toEqual(["Plain"]);

    server.model.script = slow;
    await expect(ada.call("jobs.resume", { id: owned.id })).rejects.toMatchObject(belongs);
    await expect(ada.call("conversations.goOn", { id: owned.conversationId })).rejects.toMatchObject(belongs);
    expect(jobs.get(space, owned.id).state).toBe("paused");

    await ada.call("conversations.goOn", { id: plain.conversationId });
    await becomes(plain.id, "running");
    expect((await ada.call("jobs.pause", { id: plain.id })).state).toBe("paused");
    const atWork = create("At work", { owner });
    await becomes(atWork.id, "running");
    await expect(ada.call("jobs.pause", { id: atWork.id })).rejects.toMatchObject(belongs);
    expect(jobs.get(space, atWork.id).state).toBe("running");
    server.model.script = () => ({ text: "Done." });
    await ada.call("jobs.cancel", { id: atWork.id });
    expect((await ada.call("jobs.resume", { id: plain.id })).state).toMatch(/queued|running/);
    await becomes(plain.id, "finished");
  });

  it("still belongs to it after the server has started again, and goes on", async () => {
    const { server, ada, userId, heard, create, becomes, jobs, space } = await work();
    const first = create("First", { owner });
    await becomes(first.id, "finished");
    const another = create("Of another", { owner: { ...owner, id: "another" } }), plain = create("Plain");
    for (const { id } of [another, plain]) await becomes(id, "finished");
    server.model.script = slow;
    const second = create("Second", { owner: { ...owner, step: "repair:2" } });
    await expect.poll(() => server.model.working.length).toBe(1);
    expect(jobs.ownerOf(space, second.conversationId)).toEqual({ ...owner, step: "repair:2" });
    expect(jobs.ownerOf(space, plain.conversationId)).toBeUndefined();
    ada.close();
    await server.stop();
    running.length = 0;
    expect(heard.map(({ title }) => title)).toEqual(["First", "Of another"]);

    server.model.script = () => ({ text: "Done." });
    const again = await begin({ dir: server.dir, model: server.model, modelPort: server.modelPort });
    const its = again.services.spaces.get(userId);
    await expect.poll(() => again.heard).toEqual([{ title: "Second", state: "finished", written: "finished", owner: { ...owner, step: "repair:2" } }]);
    expect(again.services.jobs.ownedBy(its, owner.feature, owner.id)).toMatchObject([
      { job: { id: first.id, state: "finished" }, owner }, { job: { id: second.id, state: "finished" }, owner: { ...owner, step: "repair:2" } },
    ]);
    expect(again.services.jobs.ownedBy(its, "factory", owner.id)).toEqual([]);
  });
});
