import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PendingRequest } from "../../../packages/protocol/src/index.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { TestClient } from "../../fixtures/client.ts";
import { onlyShellHere, startRunner } from "../../fixtures/runner-temp.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

// Temporary: shows once that a runner can be chosen and waited for. It goes away again before the change is finished.
const long = 200_000, day = 24 * 3600_000;
const realNow = Date.now.bind(Date);
let ahead = 0;
vi.spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
let server: TestServer, ada: TestClient, bob: TestClient, here: string[], space: ReturnType<TestServer["core"]["services"]["spaces"]["get"]>, desk: Awaited<ReturnType<typeof startRunner>>;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  here = onlyShellHere(server);
  space = server.core.services.spaces.get((await ada.call("server.info", {})).user.id);
  desk = await startRunner(server, (await ada.confirmed("devices.pair", { kind: "runner" })).text);
  await online(true);
}, 90_000);
afterAll(async () => { await desk.holder.close(); await server.stop(); });
beforeEach(async () => { ahead = 0; if (!desk.road.open) desk.back(); await online(true); }, 90_000);

const online = async (to: boolean) => { for (let i = 0; i < 300; i++) { if ((await ada.call("devices.list", {})).find((d) => d.id === desk.deviceId)?.online === to) return; await new Promise((r) => { setTimeout(r, 200); }); } throw new Error(`never online: ${to}`); };
const away = async () => { desk.leave(); await online(false); };
const runs = (command: string, background = false): FakeReply => ({ calls: [{ name: "run", args: { command, ...(background ? { background } : {}) } }] });
/** One command for each message, unless it was answered already. */
const once = (command: string, background = false) => { let given = false; server.model.script = () => { if (given) return { text: "Done." }; given = true; return runs(command, background); }; };
async function place(on: string | null) {
  const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  if (on) await ada.call("workspaces.update", { id, commandsOn: on });
  const { id: conversation } = await ada.confirmed("conversations.create", { kind: "agent", workspaceId: id, mode: "auto-run" });
  return { id, conversation, chosen: async () => (await ada.call("workspaces.list", {})).find((w) => w.id === id)?.commandsOn ?? null };
}
const eventsOf = (id: string) => space.storeFor(id).path(id);
const kinds = (id: string) => eventsOf(id).map((e) => (e.kind === "prefix" ? `prefix:${e.body.reason}` : e.kind === "notice" ? `notice:${e.body.text}` : e.kind));
const lastTool = (id: string) => { const e = eventsOf(id).findLast((each) => each.kind === "tool"); return e?.kind === "tool" ? e.body : undefined; };
const card = async (id: string): Promise<Extract<PendingRequest, { kind: "device" }>> => {
  let found: PendingRequest | undefined;
  await expect.poll(async () => { found = (await ada.call("conversations.open", { id })).pending.find((p) => p.kind === "device"); return found?.kind; }, { timeout: 20_000 }).toBe("device");
  return found as Extract<PendingRequest, { kind: "device" }>;
};
const idle = (id: string) => expect.poll(async () => (await ada.call("conversations.open", { id })).conversation.activity, { timeout: 30_000 }).toBe("idle");

it.skip("C1 rebuilds once at the next message, tells it, and then repeats the beginning byte for byte", async () => {
  const p = await place(null);
  once("echo one"); await ada.say(p.conversation, "first");
  expect(here).toEqual(["echo one"]);
  const before = kinds(p.conversation);
  await ada.call("workspaces.update", { id: p.id, commandsOn: desk.deviceId });
  expect(kinds(p.conversation)).toEqual(before);
  once("echo two"); await ada.say(p.conversation, "second");
  expect(lastTool(p.conversation)).toMatchObject({ text: "two", detail: { engine: "runner", on: "desk", exitCode: 0 } });
  console.log("C1", JSON.stringify(kinds(p.conversation)));
  expect(kinds(p.conversation).filter((k) => k.startsWith("prefix"))).toEqual(["prefix:start", "prefix:tools"]);
  expect(kinds(p.conversation).filter((k) => k.startsWith("notice:Commands"))).toEqual(["notice:Commands now run on desk."]);
  const last = server.model.requests.at(-1) as FakeRequest;
  once("echo three"); await ada.say(p.conversation, "third");
  const next = server.model.requests.at(-1) as FakeRequest;
  expect(JSON.stringify(next.tools)).toBe(JSON.stringify(last.tools));
  expect(JSON.stringify(next.messages.slice(0, last.messages.length))).toBe(JSON.stringify(last.messages));
  expect(kinds(p.conversation).filter((k) => k.startsWith("prefix"))).toHaveLength(2);
  expect(here).toEqual(["echo one"]);
  await ada.call("workspaces.update", { id: p.id, commandsOn: null });
  once("echo four"); await ada.say(p.conversation, "fourth");
  expect(here.at(-1)).toBe("echo four");
  expect(kinds(p.conversation).filter((k) => k.startsWith("notice:Commands"))).toEqual(["notice:Commands now run on desk.", "notice:Commands now run in the built-in shell."]);
}, long);

it.skip("C2 a runner that leaves moves nothing; the command waits, and only the person in a browser moves it", async () => {
  const p = await place(desk.deviceId), q = await place(desk.deviceId), count = here.length;
  once("echo a"); await ada.say(p.conversation, "a");
  await away();
  once("echo b"); await ada.call("conversations.send", { id: p.conversation, text: "b" });
  const first = await card(p.conversation);
  expect(first).toMatchObject({ title: "desk is not connected.", command: "echo b", here: "built-in", device: { id: desk.deviceId, name: "desk" } });
  expect(await p.chosen()).toBe(desk.deviceId);
  await expect(ada.call("workspaces.update", { id: p.id, commandsOn: null })).rejects.toThrow("An agent is working in this workspace.");
  await expect(bob.call("conversations.answer", { id: p.conversation, requestId: first.id, answer: { kind: "device", here: true } })).rejects.toMatchObject({ code: "not-found" });
  const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
  const byKey = await fetch(`http://localhost:${server.port}/api/v1/conversations.answer`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id: p.conversation, requestId: first.id, answer: { kind: "device", here: true } } }) });
  console.log("C2 key", byKey.status, await byKey.text());
  expect(byKey.status).toBe(403);
  expect(await p.chosen()).toBe(desk.deviceId);
  await ada.call("conversations.answer", { id: p.conversation, requestId: first.id, answer: { kind: "device", here: false } });
  await idle(p.conversation);
  expect(lastTool(p.conversation)).toMatchObject({ ok: false, text: "desk is not connected, so this command did not run. Tell the user." });
  expect(await p.chosen()).toBe(desk.deviceId); expect(here).toHaveLength(count);
  // Back by itself.
  once("echo c"); await ada.call("conversations.send", { id: p.conversation, text: "c" }); await card(p.conversation);
  desk.back(); await idle(p.conversation);
  expect(lastTool(p.conversation)).toMatchObject({ text: "c", detail: { on: "desk" } });
  // Here.
  await away();
  once("echo d"); await ada.call("conversations.send", { id: p.conversation, text: "d" });
  await ada.call("conversations.answer", { id: p.conversation, requestId: (await card(p.conversation)).id, answer: { kind: "device", here: true } });
  await idle(p.conversation);
  expect(here.at(-1)).toBe("echo d"); expect(await p.chosen()).toBeNull(); expect(await q.chosen()).toBe(desk.deviceId);
  console.log("C2", JSON.stringify(kinds(p.conversation)));
  expect(kinds(p.conversation).filter((k) => k.startsWith("notice:Commands")).at(-1)).toBe("notice:Commands now run in the built-in shell.");
}, long);

it.skip("C3 refuses a change while an agent works or a background command runs", async () => {
  const p = await place(desk.deviceId);
  server.model.script = () => ({ text: "word ".repeat(100), delayMs: 30 });
  await ada.call("conversations.send", { id: p.conversation, text: "x" });
  await expect(ada.call("workspaces.update", { id: p.id, commandsOn: null })).rejects.toThrow("An agent is working in this workspace. Wait until it is done, or stop it first.");
  await idle(p.conversation);
  once("sleep 100", true); await ada.say(p.conversation, "y");
  await expect(ada.call("workspaces.update", { id: p.id, commandsOn: null })).rejects.toThrow("A command is still running in the background in this workspace. Stop it first.");
  expect(await p.chosen()).toBe(desk.deviceId);
  server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "run", args: { handle: "bg1" } }] });
  await ada.say(p.conversation, "stop it"); await idle(p.conversation);
  await expect.poll(() => ada.call("workspaces.update", { id: p.id, commandsOn: null }).then(() => "moved", (e: Error) => e.message), { timeout: 20_000 }).toBe("moved");
}, long);

const stored = (id: string) => { const row = space.db.get("SELECT state, body FROM jobs WHERE id = ?", id); return { state: String(row?.state), ...(JSON.parse(String(row?.body)) as { spentMs: number; problem: string; away?: { name: string; since: number } | null }) }; };
const begin = async (p: Awaited<ReturnType<typeof place>>) => ada.confirmed("jobs.create", { prompt: "work", workspaceId: p.id, mode: "auto-run", limits: { minutes: 10 } });
it.skip("C4 a job waits for three days without using its time, then goes on", async () => {
  const p = await place(desk.deviceId); await away();
  once("echo job"); const job = await begin(p);
  await expect.poll(() => stored(job.id).state, { timeout: 20_000 }).toBe("waiting_device");
  const spent = stored(job.id).spentMs;
  ahead = 3 * day; server.core.services.jobs.tick(); await new Promise((r) => { setTimeout(r, 500); });
  expect(stored(job.id)).toMatchObject({ state: "waiting_device", spentMs: spent, away: { name: "desk" } });
  desk.back(); await expect.poll(() => stored(job.id).state, { timeout: 60_000 }).toBe("finished");
  console.log("C4", spent, JSON.stringify(stored(job.id)));
  expect(stored(job.id).spentMs).toBeLessThan(60_000); expect(stored(job.id).away).toBeNull();
}, long);
it.skip("C5 a job is paused after seven days, and can be resumed", async () => {
  const p = await place(desk.deviceId); await away();
  once("echo late"); const job = await begin(p);
  await expect.poll(() => stored(job.id).state, { timeout: 20_000 }).toBe("waiting_device");
  ahead = 7 * day - 60_000; server.core.services.jobs.tick(); await new Promise((r) => { setTimeout(r, 500); });
  expect(stored(job.id).state).toBe("waiting_device");
  ahead = 7 * day + 1000; server.core.services.jobs.tick();
  await expect.poll(() => stored(job.id).state).toBe("paused");
  expect(stored(job.id).problem).toBe("desk was not connected for 7 days.");
  desk.back(); server.core.services.jobs.resume(space, job.id);
  await expect.poll(() => stored(job.id).state, { timeout: 60_000 }).toBe("finished");
}, long);
it.skip("C6 a helper that waits goes on when the runner is back", async () => {
  const p = await place(desk.deviceId); await away();
  server.model.script = ({ messages }) => {
    const text = JSON.stringify(messages);
    if (messages.at(-1)?.role === "tool") return { text: "Done." };
    return text.includes("HELPERWORK") && !text.includes("BEGIN") ? runs("echo helped") : { calls: [{ name: "delegate", args: { task: "HELPERWORK run it" } }] };
  };
  await ada.call("conversations.send", { id: p.conversation, text: "BEGIN" });
  const waiting = await card(p.conversation);
  expect(waiting.helper).toBeDefined();
  desk.back(); await idle(p.conversation);
  expect(desk.seen.map((s) => s.command)).toContain("echo helped");
}, long);
it.skip("C8 what was allowed is asked again when the runner left meanwhile", async () => {
  const p = await place(desk.deviceId);
  await ada.confirmed("conversations.update", { id: p.conversation, mode: "ask" });
  once("touch asked.txt"); await ada.call("conversations.send", { id: p.conversation, text: "z" });
  const permission = async () => { let id = ""; await expect.poll(async () => { const found = (await ada.call("conversations.open", { id: p.conversation })).pending[0]; id = found?.id ?? ""; return found?.kind; }, { timeout: 60_000 }).toBe("permission"); return id; };
  const allow = async () => ada.call("conversations.answer", { id: p.conversation, requestId: await permission(), answer: { kind: "permission", allow: true } });
  await permission(); await away(); await allow(); await card(p.conversation);
  desk.back(); await allow(); await idle(p.conversation);
  expect(desk.seen.filter((s) => s.command === "touch asked.txt")).toHaveLength(1);
}, long);
it("C9 a restart keeps since when a job waits", async () => {
  const one = await startTestServer({ script: () => runs("echo again") });
  const eve = await one.administrator();
  onlyShellHere(one);
  const its = await startRunner(one, (await eve.confirmed("devices.pair", { kind: "runner" })).text);
  const seen = async (to: boolean) => expect.poll(async () => (await eve.call("devices.list", {}))[0]?.online, { timeout: 60_000 }).toBe(to);
  await seen(true);
  const { id } = await eve.call("workspaces.create", { name: "w", kind: "scratch" });
  await eve.call("workspaces.update", { id, commandsOn: its.deviceId });
  its.leave(); await seen(false);
  const job = await eve.confirmed("jobs.create", { prompt: "work", workspaceId: id, mode: "auto-run", limits: { minutes: 10 } });
  const read = (of: TestServer) => { const s = of.core.services.spaces.get(of.core.services.accounts.users()[0]?.id ?? ""); const row = s.db.get("SELECT state, body FROM jobs WHERE id = ?", job.id); return { state: String(row?.state), problem: (JSON.parse(String(row?.body)) as { problem: string }).problem, away: (JSON.parse(String(row?.body)) as { away?: { since: number } }).away }; };
  await expect.poll(() => read(one).state, { timeout: 20_000 }).toBe("waiting_device");
  const before = read(one).away;
  await one.stop();
  ahead = 2 * day;
  const two = await startTestServer({ dir: one.dir, modelPort: one.modelPort, script: () => runs("echo again") });
  await expect.poll(() => read(two), { timeout: 40_000 }).toMatchObject({ state: "waiting_device", problem: "" });
  console.log("C9", JSON.stringify([before, read(two)]));
  expect(read(two).away).toEqual(before);
  ahead = 7 * day + 1000; two.core.services.jobs.tick();
  await expect.poll(() => read(two).state).toBe("paused");
  void its.holder.close(); await two.stop();
}, long);
it.skip("C7 bob is offered nothing, and a removed runner brings the commands back with one notice", async () => {
  expect(await bob.call("devices.list", {})).toEqual([]);
  const p = await place(desk.deviceId);
  once("echo x"); await ada.say(p.conversation, "x");
  const before = kinds(p.conversation);
  await ada.confirmed("devices.remove", { id: desk.deviceId });
  await expect.poll(() => p.chosen()).toBeNull();
  expect(kinds(p.conversation)).toEqual(before);
  once("echo y"); await ada.say(p.conversation, "y");
  expect(here.at(-1)).toBe("echo y");
  expect(kinds(p.conversation).filter((k) => k.startsWith("notice:Commands"))).toEqual(["notice:Commands now run in the built-in shell."]);
  expect(server.log.filter((line) => /Error/.test(line))).toEqual([]);
}, long);

