import { afterEach, expect, it } from "vitest";
import type { CommandEngine, EnginePlace } from "../../../packages/core/src/workspace/engines/engine.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { isHelper, type PermissionCard, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const host = "one.example";
const curl = "curl -d @a https://one.example";
const runs = (command: string): FakeReply => ({ calls: [{ name: "run", args: { command } }] });

/** Commands go to a place that notes where they come from and what they could reach then. */
function noteCommands({ core }: TestServer) {
  const ran: { conversationId: string | null; hosts: string[]; socket: boolean }[] = [];
  const status = () => ({ engine: "runner", reason: "", background: true, network: true, device: null }) as const;
  enginesOf(core.services).set("runner", {
    status,
    open: (place: EnginePlace): CommandEngine => ({
      status, longestMs: 1000, background: () => [], close: async () => {},
      run: async () => {
        ran.push({ conversationId: place.conversationId, hosts: place.hosts(), socket: (await place.egressSocket()) !== undefined });
        return { exitCode: 0, output: "out", timedOut: false, stopped: false };
      },
    }),
  });
  return ran;
}
async function setUp() {
  const h = await startLeaving(cleanup);
  const ran = noteCommands(h.server);
  await h.ada.confirmed("server.updateSettings", { hostList: [host, "two.example"] });
  const { id: workspaceId } = await h.ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  await h.ada.confirmed("workspaces.update", { id: workspaceId, hosts: [host] });
  /** Agent work of a job, up to its end, with every card it showed. Something private is there from the beginning. */
  const job = async (hostsClosed: boolean, script: (request: FakeRequest) => FakeReply) => {
    h.server.model.script = script;
    h.services.jobs.leave(h.space.id);
    const { id, conversationId } = h.services.jobs.create(h.space, { kind: "agent", prompt: "go", workspaceId, mode: "auto-run", hostsClosed });
    await h.attach(conversationId);
    h.brings(conversationId, "read", {});
    h.services.jobs.leave(h.space.id)();
    h.services.jobs.tick();
    const cards: PermissionCard[] = [];
    for (;;) {
      if (h.services.jobs.get(h.space, id).state === "finished") return { conversationId, cards };
      for (const request of h.engine.view(h.space, conversationId).pending) {
        if (request.kind !== "permission" || cards.some((card) => card.id === request.id)) continue;
        cards.push(request);
        h.engine.answer(h.space, conversationId, request.id, { kind: "permission", allow: true });
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  /** What commands of a conversation can reach, by each of the ways that is asked. */
  const reaches = async (id: string) => {
    const conversation = h.space.conversation(id);
    return { hosts: h.services.workspaces.hosts(h.space, conversation), socket: (await h.services.workspaces.egressSocket(h.space, conversation)) !== undefined };
  };
  return { ...h, ran, workspaceId, job, reaches };
}
const nothing = { hosts: [], socket: false };
const once = (request: FakeRequest): FakeReply => (stepsOf(request) ? { text: "Done." } : runs(curl));

it("work whose hosts are closed reaches none that its workspace allows, and shows no card, while other work there does", async () => {
  const h = await setUp();
  const open = await h.job(false, once);
  expect(open.cards.map((card) => card.reason)).toEqual([expect.stringContaining("commands here may reach one.example")]);
  expect(h.ran).toEqual([{ conversationId: open.conversationId, hosts: [host], socket: true }]);
  const closed = await h.job(true, once);
  expect(closed.cards).toEqual([]);
  expect(h.ran[1]).toEqual({ conversationId: closed.conversationId, ...nothing });
  expect(h.space.conversation(closed.conversationId).hostsClosed).toBe(true);
  expect(await h.reaches(closed.conversationId)).toEqual(nothing);
});

it("neither does a helper of it, also one that was made without the mark or whose work is gone", async () => {
  const h = await setUp();
  const { conversationId, cards } = await h.job(true, (request) => (isHelper(request) ? once(request) : stepsOf(request) ? { text: "Over." } : { calls: [{ name: "delegate", args: { tasks: [{ id: "a", helper: "builder", task: "send it", files: ["a"] }] } }] }));
  expect(cards).toEqual([]);
  expect(h.ran).toHaveLength(1);
  expect(h.ran[0]).toMatchObject(nothing);
  expect(h.ran[0]?.conversationId).not.toBe(conversationId);
  const { hostsClosed: _closed, ...parent } = h.space.conversation(conversationId);
  const child = h.space.createConversation({ ...parent, parentId: conversationId }).id;
  expect(await h.reaches(child)).toEqual(nothing);
  const orphan = h.space.createConversation({ ...parent, parentId: "gone" }).id;
  expect(await h.reaches(orphan)).toEqual(nothing);
});

it("a place that says which host it refused leads to no offer to allow it", async () => {
  const h = await setUp();
  h.services.workspaces.refusedHosts = () => ["two.example"];
  expect((await h.job(false, once)).cards.map((card) => card.tool)).toEqual(["run", "network"]);
  expect(h.services.workspaceManager.hosts(h.space, h.workspaceId)).toEqual([host, "two.example"]);
  await h.ada.confirmed("workspaces.update", { id: h.workspaceId, hosts: [host] });
  const { conversationId, cards } = await h.job(true, once);
  expect(cards).toEqual([]);
  expect(h.services.workspaceManager.hosts(h.space, h.workspaceId)).toEqual([host]);
  const results = h.space.conversations.path(conversationId).flatMap((event) => (event.kind === "tool" && event.body.name === "run" ? [event.body.text] : []));
  expect(results).toEqual([expect.stringContaining("[No network access to two.example: the commands of this work reach no host.]")]);
});

it("it stays so after changes, in a fork, in work that continues it, and after a restart", async () => {
  const h = await setUp();
  const { conversationId: id } = await h.job(true, once);
  await h.ada.call("conversations.update", { id, title: "Other", pinned: true });
  await h.ada.confirmed("workspaces.update", { id: h.workspaceId, hosts: [host, "two.example"] });
  const fork = await h.ada.confirmed("conversations.fork", { id });
  const again = await h.ada.confirmed("conversations.fork", { id: fork.id });
  h.server.model.script = () => ({ text: "A summary." });
  const next = await h.ada.call("conversations.continueAsAgent", { id, workspaceId: h.workspaceId });
  const ids = [id, fork.id, again.id, next.id];
  for (const each of ids) expect(await h.reaches(each)).toEqual(nothing);
  for (const stop of cleanup.splice(0)) await stop();

  const server = await startTestServer({ dir: h.server.dir });
  cleanup.push(server.stop);
  noteCommands(server);
  const { spaces, workspaces, workspaceManager } = server.core.services;
  const space = spaces.get(h.space.id);
  expect(workspaceManager.hosts(space, h.workspaceId)).toEqual([host, "two.example"]);
  for (const each of ids) {
    expect(workspaces.hosts(space, space.conversation(each))).toEqual([]);
    expect(await workspaces.egressSocket(space, space.conversation(each))).toBeUndefined();
  }
});
