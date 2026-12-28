/**
 * A real server with its database.
 * @module-tag slow
 */
import { afterEach, describe, expect, it } from "vitest";
import { factoryStore, type StoredOrder } from "../../../packages/core/src/factory/store.ts";
import type { LineSettings, OrderState } from "../../../packages/protocol/src/index.ts";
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
