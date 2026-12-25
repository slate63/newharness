import { afterEach, describe, expect, it, vi } from "vitest";
import { DeviceQuestions } from "../../packages/core/src/folders/device-questions.ts";
import { heldId } from "../../packages/core/src/folders/held.ts";
import type { PendingRequest, PermissionMode } from "../../packages/protocol/src/index.ts";
import type { HeldFolder } from "../../packages/protocol/src/holder.ts";
import { member } from "../fixtures/assistant.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeReply } from "../fixtures/fake-model.ts";
import { FakeHolder, folderOf, sha, wait } from "../fixtures/holder-temp.ts";
import { isHelper, stepsOf } from "../fixtures/leaving.ts";
import { startTestServer } from "../fixtures/server.ts";

// Temporary: shows once what this change is for. It goes away again before the change is finished.
const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const stop of cleanup.splice(0)) await stop(); });
const device = "device-of-ada", folder = "folder-1", workspaceId = heldId(device, folder);
type DeviceCard = Extract<PendingRequest, { kind: "device" }>;
const call = (name: string, args: unknown): FakeReply => ({ calls: [{ name, args }] });
const code = (work: Promise<unknown>) => work.then(() => "none", (error: { code?: string; message: string }) => `${error.code}: ${error.message}`);
const title = "Change a.txt?", diff = "@@ -1,2 +1,2 @@\n one\n-two\n+three\n";
const over = "not-found: That question was already answered or is no longer needed.";
const edit = call("edit", { path: "a.txt", old_text: "two", new_text: "three" });

async function world({ more = {} }: { more?: Partial<HeldFolder> } = {}) {
  const server = await startTestServer();
  cleanup.unshift(() => server.stop());
  const ada = await server.administrator();
  const adaId = (await ada.call("server.info", {})).user.id;
  const mac = new FakeHolder(server, adaId, device, "MacBook");
  mac.files.set("/workspace/a.txt", "one\ntwo\n");
  mac.folders = [folderOf(folder, { mode: "ask", answersFromWeb: true, commands: { engine: "sandbox", reason: "", background: true, network: false }, ...more })];
  // A change waits until the test says what becomes of it.
  mac.answer = (c) => (["writeText", "revert", "run"].includes(c.do) ? { never: true } : undefined);
  await mac.connect();
  const { services } = server.core;
  const space = services.spaces.get(adaId);
  const agent = async (mode: PermissionMode = "ask", extra = {}) => (await ada.confirmed("conversations.create", { kind: "agent", workspaceId, mode, ...extra })).id;
  const pending = async (id: string, who = ada) => (await who.call("conversations.open", { id })).pending as DeviceCard[];
  const waits = async (what = "writeText", count = 1) => { await expect.poll(() => mac.calls.filter((each) => each.call.do === what).length, { timeout: 10_000 }).toBe(count); return mac.calls.findLast((each) => each.call.do === what)!.n; };
  const shown = async (id: string) => { await expect.poll(async () => (await pending(id)).length, { timeout: 5000 }).toBe(1); return (await pending(id))[0]!; };
  const none = async (id: string) => { await expect.poll(async () => (await pending(id)).length, { timeout: 5000 }).toBe(0); };
  /** Begins work that stops at the change of a file. Gives the number of the call. */
  const begin = async (id: string, first: FakeReply = edit) => { const before = mac.did("writeText").length; server.model.script = (r) => (stepsOf(r) ? { text: "Done." } : first); await ada.call("conversations.send", { id, text: "go" }); return waits("writeText", before + 1); };
  const answer = (id: string, requestId: string, given: Record<string, unknown> = { allow: true }, who: TestClient = ada) => code(who.call("conversations.answer", { id, requestId, answer: { kind: "device", ...given } as never }));
  const result = async (id: string) => (await ada.settled(id)).events.findLast((e) => e.kind === "tool")?.body as { ok: boolean; text: string };
  const told = (who = ada) => who.events.filter((e) => e.type === "notification");
  return { server, services, ada, adaId, mac, space, agent, pending, waits, shown, none, begin, answer, result, told };
}

describe("what a computer asks", () => {
  it("is one card, which goes away once it is answered there", async () => {
    const { mac, agent, begin, shown, none, result, pending } = await world({ more: { answersFromWeb: false } });
    const id = await agent(), n = await begin(id);
    expect(await pending(id)).toEqual([]);
    mac.ask(n, title, diff, { answerable: false });
    const card = await shown(id);
    expect(card).toMatchObject({ kind: "device", title, device: { id: device, name: "MacBook" }, command: "", here: null, asking: { subject: diff, subjectKind: "diff", answerable: false } });
    expect(Math.abs(Date.parse(card.asking!.since) - Date.now())).toBeLessThan(10_000);
    // The same once more is the same card.
    mac.ask(n, title, diff, { answerable: false }); await wait(80);
    expect((await pending(id)).map((each) => each.id)).toEqual([card.id]);
    mac.closed(n);
    await none(id);
    mac.done(n, { created: false });
    expect(await result(id)).toMatchObject({ ok: true });
    expect(mac.answers).toEqual([]);
  });
  it("is answered from the browser with the number and the hash of the card, once", async () => {
    const { mac, agent, begin, shown, none, answer, result } = await world();
    const id = await agent(), n = await begin(id);
    const hash = mac.ask(n, title, diff);
    const card = await shown(id);
    expect(card.asking?.answerable).toBe(true);
    // Twice at the same moment.
    const both = await Promise.all([answer(id, card.id), answer(id, card.id, { allow: false })]);
    expect(both).toEqual(["none", over]);
    await none(id); await wait(80);
    expect(mac.answers).toEqual([{ type: "answer", folderId: folder, n, hash, allow: true, feedback: "" }]);
    expect(await answer(id, card.id)).toBe(over);
    mac.closed(n); mac.done(n, { created: false });
    expect(await result(id)).toMatchObject({ ok: true });
    // A no with words.
    const next = await agent(), m = await begin(next), again = mac.ask(m, title, diff);
    expect(await answer(next, (await shown(next)).id, { allow: false, feedback: " use other words " })).toBe("none");
    await wait(80);
    expect(mac.answers.at(-1)).toEqual({ type: "answer", folderId: folder, n: m, hash: again, allow: false, feedback: "use other words" });
    mac.refuse(m, "The person said no: use other words");
    expect((await result(next)).text).toContain("use other words");
  });
  it("refuses every other answer, and sends nothing", async () => {
    const { server, mac, ada, agent, begin, shown, pending, answer, none, result } = await world();
    const id = await agent(), n = await begin(id);
    mac.ask(n, title, diff);
    const first = await shown(id);
    // Another person, an administrator among them.
    const bob = await member(server, ada);
    expect(await answer(id, first.id, { allow: true }, bob)).toContain("not-found");
    const { code: invited } = await ada.confirmed("users.invite", { role: "administrator" });
    const eve = new TestClient(server.port);
    await eve.signIn("invitation", { code: invited, username: "eve", password: eve.password }); await eve.connect();
    expect((await eve.call("server.info", {})).user.role).toBe("administrator");
    expect(await answer(id, first.id, { allow: true }, eve)).toContain("not-found");
    expect(await code(eve.call("conversations.open", { id }))).toContain("not-found");
    // Their own conversation with the number of this card.
    const own = (await eve.call("conversations.create", { kind: "chat" })).id;
    expect(await answer(own, first.id, { allow: true }, eve)).toBe(over);
    // A reader of a shared copy.
    const share = await ada.confirmed("server.updateSettings", { sharing: "people" }).then(() => ada.call("shares.create", { conversationId: id, audience: { to: "everyone" }, follows: true, days: 7 }));
    const copy = JSON.stringify(await bob.call("shares.open", { id: share.id }));
    expect(copy).not.toContain("three"); expect(copy).not.toContain(first.id);
    expect(await answer(id, first.id, { allow: true }, bob)).toContain("not-found");
    // Nobody who is signed in.
    const params = { id, requestId: first.id, answer: { kind: "device", allow: true } };
    expect((await ada.http("POST", "/api/v1/conversations.answer", JSON.stringify({ params }), { cookie: "" })).status).toBe(401);
    // A program with an API key of Ada's own, for yes and for no.
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    for (const allow of [true, false]) {
      const reply = await ada.http("POST", "/api/v1/conversations.answer", JSON.stringify({ params: { ...params, answer: { kind: "device", allow } } }), { authorization: `Bearer ${key}`, cookie: "" });
      expect(reply.status).toBe(403); expect(reply.body).toContain("An API key cannot answer this.");
    }
    // Answers of another shape.
    for (const given of [{}, { here: true }, { here: false }, { here: true, allow: true }]) expect(await answer(id, first.id, given)).toBe("invalid: That answer does not fit the question.");
    expect(await code(ada.call("conversations.answer", { id, requestId: first.id, answer: { kind: "permission", allow: true } }))).toContain("invalid");
    expect((await pending(id))[0]?.id).toBe(first.id);
    // It changed: the old card counts no more.
    mac.ask(n, title, diff.replace("three", "four")); await wait(80);
    const second = await shown(id);
    expect(second.id).not.toBe(first.id);
    expect(await answer(id, first.id)).toBe(over);
    // The computer takes no answers from here for this one.
    mac.ask(n, title, diff, { answerable: false }); await wait(80);
    const third = await shown(id);
    expect(await answer(id, second.id)).toBe(over);
    expect(await answer(id, third.id)).toBe("refused: Answer it on MacBook.");
    // The words are not those of the hash.
    mac.ask(n, title, diff, { hash: sha("something else") }); await wait(80);
    expect((await shown(id)).asking?.answerable).toBe(false);
    expect(await answer(id, (await shown(id)).id)).toBe("refused: Answer it on MacBook.");
    // The person takes the permission back on the computer while the card is open, and gives it again.
    mac.ask(n, title, diff); await wait(80);
    const open = await shown(id);
    expect(open.asking?.answerable).toBe(true);
    mac.link(folderOf(folder, { mode: "ask", answersFromWeb: false })); await wait(80);
    expect((await shown(id)).asking?.answerable).toBe(false);
    expect(await answer(id, open.id)).toBe(over);
    expect(await answer(id, (await shown(id)).id)).toBe("refused: Answer it on MacBook.");
    mac.link(folderOf(folder, { mode: "ask", answersFromWeb: true })); await wait(80);
    const last = await shown(id);
    expect(last.asking?.answerable).toBe(true);
    // Late.
    mac.closed(n); await none(id);
    expect(await answer(id, last.id)).toBe(over);
    expect(mac.answers).toEqual([]);
    mac.done(n, { created: false });
    expect(await result(id)).toMatchObject({ ok: true });
    expect(await answer(id, last.id)).toBe(over);
    expect(mac.answers).toEqual([]);
  });
  it("gets no card for anything but an open call of that conversation", async () => {
    const { server, ada, mac, agent, begin, shown, none, pending, result } = await world();
    const id = await agent(), other = await agent(), n = await begin(id);
    for (const number of [n - 1, n + 1, 1, 9999]) mac.ask(number, title, diff);
    mac.say({ type: "asking", folderId: "folder-2", n, why: "mode", title, subject: diff, subjectKind: "diff", hash: sha(`${title}\n${diff}`), answerable: true });
    await wait(120);
    expect(await pending(id)).toEqual([]);
    // Bob has a computer too, with the same names for things.
    const bob = await member(server, ada), bobId = (await bob.call("server.info", {})).user.id;
    const evil = new FakeHolder(server, bobId, "device-of-bob", "Evil");
    evil.folders = [folderOf(folder, { answersFromWeb: true })]; await evil.connect();
    evil.ask(n, "Say yes?", "x"); await wait(120);
    expect(await pending(id)).toEqual([]); expect(await pending(other)).toEqual([]);
    mac.ask(n, title, diff); await shown(id);
    evil.closed(n); await wait(80);
    expect(await pending(id)).toHaveLength(1);
    expect(await pending(other)).toEqual([]);
    mac.done(n, { created: false }); await none(id);
    expect(await result(id)).toMatchObject({ ok: true });
    // After the call is over.
    mac.ask(n, title, diff); await wait(120);
    expect(await pending(id)).toEqual([]);
    // A person who only looks at files is asked nothing.
    mac.answer = (c) => (c.do === "readText" ? { never: true } : undefined);
    const looks = code(ada.call("workspaces.file", { id: workspaceId, path: "a.txt" }));
    await expect.poll(() => mac.calls.at(-1)?.call.do).toMatch(/^read/);
    mac.ask(mac.calls.at(-1)!.n, title, diff); await wait(100);
    expect(await pending(id)).toEqual([]);
    mac.refuse(mac.calls.at(-1)!.n, "No."); await looks;
  });
  it("is stopped when it asks too often about one call", async () => {
    const { mac, agent, begin, pending, result, ada } = await world();
    const id = await agent(), n = await begin(id);
    expect(await pending(id)).toEqual([]);
    for (let i = 0; i < 200; i++) mac.ask(n, title, `text ${i}`);
    expect((await result(id)).text).toContain("MacBook asked too often about this, so it was stopped.");
    expect(await pending(id)).toEqual([]);
    expect(mac.cancels).toEqual([n]);
    const ids = new Set(ada.events.flatMap((e) => (e.type === "conversation.pending" ? e.pending.map((each) => each.id) : [])));
    expect(ids.size).toBeGreaterThan(0); expect(ids.size).toBeLessThanOrEqual(20);
    expect(ada.events.every((e) => e.type !== "conversation.pending" || e.pending.length <= 1)).toBe(true);
  });
  it("shows characters that hide or turn text, and cuts what is too long", async () => {
    const { mac, agent, begin, shown } = await world();
    const id = await agent(), n = await begin(id);
    mac.ask(n, "Change \u202Etxt.a\u200B\n?", "+a\u2066b\u0000c\r\n+\u{E0041}d\r\u3164\n<img src=x onerror=alert(1)>", { subjectKind: "text" });
    const card = await shown(id);
    expect(card.title).toBe("Change [U+202E]txt.a[U+200B][U+000A]?");
    expect(card.asking?.subject).toBe("+a[U+2066]b[U+0000]c\n+[U+E0041]d[U+000D][U+3164]\n<img src=x onerror=alert(1)>");
    mac.ask(n, title, "\u200B".repeat(150_000)); await wait(200);
    const long = await shown(id);
    expect(long.asking?.subject.length).toBeLessThan(400_100);
    expect(long.asking?.subject.endsWith("[The rest is shown only on the computer.]")).toBe(true);
    expect(long.asking?.answerable).toBe(false);
  });
  it("goes away when the connection breaks, and comes back as another card", async () => {
    const { mac, agent, begin, shown, none, answer, result, waits } = await world();
    const id = await agent(), n = await begin(id);
    const hash = mac.ask(n, title, diff), before = await shown(id);
    mac.drop(); await none(id);
    expect(await answer(id, before.id)).toBe(over);
    await mac.connect();
    expect(await waits("writeText", 2)).toBe(n);
    mac.ask(n, title, diff);
    const after = await shown(id);
    expect(after.id).not.toBe(before.id);
    expect(after.asking?.since).toBe(before.asking?.since);
    expect(await answer(id, before.id)).toBe(over);
    expect(await answer(id, after.id)).toBe("none"); await wait(50);
    expect(mac.answers).toMatchObject([{ n, hash }]);
    mac.done(n, { created: false });
    expect(await result(id)).toMatchObject({ ok: true });
  });
  it("goes away when the computer says goodbye, the work is stopped, the conversation is deleted or the computer is removed", async () => {
    const { mac, ada, agent, begin, shown, none, answer, result } = await world();
    const bye = await agent(); mac.ask(await begin(bye), title, diff); const card = await shown(bye);
    await mac.leave(); await none(bye);
    expect(await answer(bye, card.id)).toBe(over);
    expect((await result(bye)).ok).toBe(false);
    await mac.connect();
    mac.ignoresCancel = true;
    const stopped = await agent(); const n = await begin(stopped); mac.ask(n, title, diff); const other = await shown(stopped);
    await ada.call("conversations.stop", { id: stopped }); await none(stopped);
    expect(mac.cancels).toContain(n);
    expect(await answer(stopped, other.id)).toBe(over);
    mac.ask(n, title, diff); await wait(100); await none(stopped);
    const deleted = await agent(); const m = await begin(deleted); mac.ask(m, title, diff); const third = await shown(deleted);
    await ada.confirmed("conversations.delete", { id: deleted });
    await expect.poll(() => mac.cancels.includes(m)).toBe(true);
    expect(await answer(deleted, third.id)).toContain("not-found");
    const removed = await agent(); mac.ask(await begin(removed), title, diff); const fourth = await shown(removed);
    await ada.confirmed("devices.remove", { id: device }); await none(removed);
    expect(await answer(removed, fourth.id)).toBe(over);
    expect(mac.answers).toEqual([]);
  });
  it("shows a helper's question in the conversation it works for", async () => {
    const { server, mac, ada, agent, shown, answer, waits, none } = await world();
    const id = await agent();
    server.model.script = (r) => (isHelper(r) ? (stepsOf(r) ? { text: "Report." } : edit) : stepsOf(r) ? { text: "Done." } : call("delegate", { tasks: [{ id: "one", helper: "builder", task: "change a", files: ["a.txt"] }] }));
    await ada.call("conversations.send", { id, text: "go" });
    const n = await waits(), hash = mac.ask(n, title, diff);
    const card = await shown(id);
    expect(card).toMatchObject({ conversationId: id, helper: { id: "one", kind: "builder" }, asking: { answerable: true } });
    expect(await answer(id, card.id)).toBe("none"); await none(id); await wait(50);
    expect(mac.answers).toMatchObject([{ n, hash, allow: true }]);
    mac.closed(n); mac.done(n, { created: false });
    const view = await ada.settled(id);
    expect(view.events.find((e) => e.kind === "tool")?.body).toMatchObject({ ok: true });
  });
  it("asks about a file that the person puts back while no reply is under way", async () => {
    const { mac, ada, agent, shown, answer, waits, none, pending } = await world();
    const id = await agent();
    expect(await pending(id)).toEqual([]);
    const reverts = code(ada.call("changes.revert", { conversationId: id, path: "a.txt" }));
    const n = await waits("revert"), hash = mac.ask(n, "Put a.txt back?", "a.txt", { subjectKind: "text" });
    const card = await shown(id);
    expect(ada.events.some((e) => e.type === "conversation.pending" && e.pending[0]?.id === card.id)).toBe(true);
    expect(await answer(id, card.id)).toBe("none"); await none(id); await wait(50);
    expect(mac.answers).toMatchObject([{ n, hash, allow: true }]);
    mac.done(n, null);
    expect(await reverts).toBe("none");
    // Deleting the conversation ends one that is open.
    const second = code(ada.call("changes.revert", { conversationId: id, path: "a.txt" }));
    const m = await waits("revert", 2); mac.ask(m, "Put a.txt back?", "a.txt", { subjectKind: "text" }); await shown(id);
    await ada.confirmed("conversations.delete", { id });
    expect(await second).toBe("conflict: Stopped.");
    expect(mac.cancels).toContain(m);
    expect(await code(pending(id))).toContain("not-found");
  });
});

describe("who is told", () => {
  it("nobody while the person sits there, and once when they left, are leaving or the screen is locked", async () => {
    const { mac, ada, agent, begin, shown, none, told } = await world();
    // A page in use somewhere else than in this conversation.
    await ada.call("presence.set", { looking: true, conversationId: null });
    let id = await agent();
    mac.say({ type: "person", at: "here" });
    let n = await begin(id); mac.ask(n, title, diff); await shown(id); await wait(150);
    expect(told()).toEqual([]);
    mac.say({ type: "person", at: "locked" });
    await expect.poll(() => told().length).toBe(1);
    expect(told()[0]).toMatchObject({ kind: "approval", conversationId: id, body: "Your computer asks for a decision." });
    mac.say({ type: "person", at: "away" }); await wait(100);
    expect(told()).toHaveLength(1);
    mac.closed(n); await none(id);
    await expect.poll(() => ada.events.some((e) => e.type === "notification.gone")).toBe(true);
    mac.done(n, { created: false }); await ada.settled(id);
    for (const at of ["locked", "away"]) {
      mac.say({ type: "person", at }); const before = told().length;
      id = await agent(); n = await begin(id); mac.ask(n, title, diff); await shown(id); await wait(150);
      expect(told().length - before).toBe(1);
      mac.done(n, { created: false }); await ada.settled(id);
    }
    // What was said counts for that connection only.
    mac.say({ type: "person", at: "here" }); await wait(50);
    await mac.leave(); await mac.connect();
    const before = told().length;
    id = await agent(); n = await begin(id); mac.ask(n, title, diff); await shown(id);
    await expect.poll(() => told().length - before).toBe(1);
    mac.done(n, { created: false }); await ada.settled(id);
  });
  it("always while the computer has not said whether somebody sits there", async () => {
    const { mac, ada, agent, begin, shown, told } = await world();
    await ada.call("presence.set", { looking: true, conversationId: null });
    const id = await agent(); const n = await begin(id); mac.ask(n, title, diff); await shown(id);
    await expect.poll(() => told().length).toBe(1);
    mac.done(n, { created: false }); await ada.settled(id);
  });
  it("always for a runner, whatever it says", async () => {
    const { services, mac, ada, agent, begin, shown, told } = await world();
    await ada.call("presence.set", { looking: true, conversationId: null });
    services.db.run("UPDATE devices SET kind = 'runner' WHERE id = ?", device);
    mac.say({ type: "person", at: "here" });
    const id = await agent(); const n = await begin(id); mac.ask(n, title, diff); await shown(id);
    await expect.poll(() => told().length).toBe(1);
    mac.done(n, { created: false }); await ada.settled(id);
  });
  it("a job needs a permission meanwhile, and work that began by itself never answers", async () => {
    const { server, services, mac, ada, space, waits, told } = await world();
    await ada.call("presence.set", { looking: true, conversationId: null });
    mac.say({ type: "person", at: "here" });
    server.model.script = (r) => (stepsOf(r) ? { text: "Done." } : edit);
    const start = await ada.confirmed("starts.save", { start: {
      name: "Nightly", enabled: true, when: { kind: "repeat", cron: "0 3 * * *", timeZone: "UTC" }, does: { kind: "agent", workspaceId, ownCopy: false, mode: "ask", limits: { turns: 20, minutes: 20 }, web: false, hosts: false },
      prompt: "go", model: null, ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "refuse", tools: [],
    } });
    const run = await ada.call("starts.runNow", { id: start.id });
    const id = run.conversationId as string;
    const n = await waits(); mac.ask(n, title, diff);
    const state = () => services.jobs.forConversation(space, id)?.state;
    await expect.poll(state).toBe("waiting_approval");
    await wait(300);
    expect(services.engine.pendingOf(id)).toMatchObject([{ kind: "device", asking: { answerable: true } }]);
    expect(mac.answers).toEqual([]);
    expect(told()).toEqual([]);
    mac.closed(n); await expect.poll(state).toBe("running");
    mac.done(n, { created: false });
    await expect.poll(state, { timeout: 10_000 }).toBe("finished");
    expect(mac.answers).toEqual([]);
  });
});

describe("a question that nobody answers", () => {
  it("ends the call after seven days, counted over lost connections", () => {
    vi.useFakeTimers();
    const taken: AbortSignal[] = [];
    const space = { id: "ada", has: () => true, conversation: () => ({ title: "t" }) };
    const engine = { isRunning: () => true, askFor: (_s: unknown, _i: string, _a: unknown, signal: AbortSignal) => { taken.push(signal); return new Promise((_, no) => { signal.addEventListener("abort", () => no(new Error("Stopped."))); }); }, pendingOf: () => [], notices: { tell: () => {}, seen: () => {} } };
    const questions = new DeviceQuestions({ engine, config: { log: () => {} } } as never, () => true);
    const during = questions.during(space as never, { conversationId: "c", root: "c", workspaceId: "w", device: { id: "d", name: "MacBook", person: "here" } as never, byPerson: false });
    const question = { title, subject: diff, subjectKind: "diff" as const, hash: sha(`${title}\n${diff}`), answerable: true, answer: () => true };
    const day = 24 * 60 * 60 * 1000;
    during.onQuestion(question);
    vi.advanceTimersByTime(4 * day);
    during.onQuestion(undefined); during.onQuestion(question);
    vi.advanceTimersByTime(3 * day - 1000);
    expect(during.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(during.signal.reason).toMatchObject({ code: "unavailable", message: "Nobody answered on MacBook." });
    void during.end();
    expect(taken.at(-1)?.aborted).toBe(true);
  });
});
