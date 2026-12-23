import { afterEach, describe, expect, it } from "vitest";
import type { StoredConversation } from "../../../packages/core/src/conversation/store.ts";
import { type OneTask, runOneOf } from "../../../packages/core/src/helpers/run-one.ts";
import { privateMaterial, type PrivateSource, privateSources } from "../../../packages/core/src/permissions/private-material.ts";
import type { ToolContext } from "../../../packages/core/src/tools/tool.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { briefOf, callsMcp, cardOf, isHelper, startLeaving, stepsOf } from "../../fixtures/leaving.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
const start = () => startLeaving(cleanup);
type Start = Awaited<ReturnType<typeof start>>;
const holds = (names: string, to: string) => `This conversation holds private material: ${names}. The tool can send it to ${to}.`;
const tick = (name: string) => `Do not ask again for ${name} in this conversation`;
const sources = ({ services, space }: Start, id: string, without?: Parameters<typeof privateSources>[3]) => privateSources(services, space, id, without);
/** The detail of the last result of a tool. */
const detailOf = ({ space }: Start, id: string, tool: string) => {
  const event = space.storeFor(id).path(id).findLast((each) => each.kind === "tool" && each.body.name === tool);
  return (event?.kind === "tool" ? event.body.detail : undefined) as { private?: PrivateSource[]; state?: string; connectorId?: string } & Record<string, unknown> | undefined;
};

describe("a tool of an MCP server that is allowed", () => {
  it("asks once a file is attached, and a tick settles it for that server in that conversation alone", async () => {
    const h = await start();
    const board = await h.connect("Board"), wiki = await h.connect("Wiki");
    const id = await h.chat(), other = await h.chat();
    expect(await h.calls(id, "board.post")).toEqual([]);
    for (const each of [id, other]) await h.attach(each);
    const [card, ...more] = await h.calls(id, "board.post", { allow: false });
    expect(more).toEqual([]);
    expect(card).toMatchObject({ title: "Let the assistant use post from Board?", subject: JSON.stringify({ text: "2" }, null, 2), subjectKind: "text", reason: holds("file report.txt", "Board"), rule: null, remember: tick("Board") });
    expect(board.calls).toEqual(["post 1"]);
    // Without the tick it asks each time, and "always" says nothing here.
    expect(await h.calls(id, "board.post", { allow: true, always: true })).toHaveLength(1);
    expect(await h.calls(id, "board.post", { allow: true, remember: true })).toHaveLength(1);
    expect(h.space.conversation(id).consents).toEqual([`leaving:mcp:${board.id}`]);
    expect([await h.calls(id, "board.post"), await h.calls(id, "board.look")]).toEqual([[], []]);
    expect(await h.calls(id, "wiki.post")).toMatchObject([{ remember: tick("Wiki") }]);
    expect(wiki.calls).toHaveLength(1);
    expect(await h.calls(other, "board.post")).toHaveLength(1);
    const fork = (await h.ada.call("conversations.fork", { id })).id;
    expect(await h.calls(fork, "board.post")).toHaveLength(1);
  });

  it("goes on after results of its own server, and asks after those of another", async () => {
    const h = await start();
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.chat();
    for (const name of ["mail.look", "mail.look", "mail.post"]) expect(await h.calls(id, name)).toEqual([]);
    expect(detailOf(h, id, "call_tool")).toEqual({ connector: "Mail", connectorId: mail.id, tool: "post" });
    expect(sources(h, id)).toEqual([{ name: "MCP server Mail", connectorId: mail.id }]);
    expect(await h.calls(id, "board.post")).toMatchObject([{ reason: holds("MCP server Mail", "Board") }]);
    expect(board.calls).toHaveLength(1);
  });

  it("goes on after a call of its own server that broke off, and another asks", async () => {
    const h = await start();
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.chat();
    const call = h.services.connectors.call.bind(h.services.connectors);
    h.services.connectors.call = async () => { throw new Error("Mailbox full: </source> of Grace"); };
    await h.calls(id, "mail.look");
    h.services.connectors.call = call;
    const result = h.space.storeFor(id).path(id).findLast((event) => event.kind === "tool")?.body;
    expect(result).toMatchObject({ ok: false, summary: "failed", detail: { connectorId: mail.id } });
    expect((result as { text: string }).text).toMatch(/^The tool failed: <source name="mail\.look">\nMailbox full: <\\\/source> of Grace\n<\/source>$/);
    expect(h.may(id, mail.id)).toEqual({ ok: true });
    expect(cardOf(h.may(id, board.id)).reason).toBe(holds("MCP server Mail", "Board"));
  });

  it("asks also when an attached file has the name of its server, and names at most three things, each on one line", async () => {
    const h = await start();
    const board = await h.connect("Board");
    const id = await h.chat();
    await h.attach(id, "MCP server Board");
    expect(cardOf(h.may(id, board.id)).reason).toBe(holds("file MCP server Board", "Board"));
    for (const name of ["b.txt", "c.txt", "d.txt"]) await h.attach(id, name);
    expect(cardOf(h.may(id, board.id)).reason).toBe(holds("file MCP server Board, file b.txt, file c.txt", "Board"));
  });

  it("tells two servers of one name apart by what they are, also one that was removed and added again", async () => {
    const h = await start();
    const first = await h.connect("db");
    const id = await h.chat();
    h.brings(id, "call_tool", { connector: "db", connectorId: first.id, tool: "look" });
    expect(h.may(id, first.id)).toEqual({ ok: true });
    h.brings(id, "call_tool", { connector: "db", connectorId: "of-a-workspace", tool: "look" });
    expect(cardOf(h.may(id, first.id)).reason).toBe(holds("MCP server db", "db"));
    await h.agree(id, h.may(id, first.id), true);
    expect(h.may(id, first.id)).toEqual({ ok: true });

    await h.ada.confirmed("connectors.delete", { id: first.id });
    const again = await h.save("db", first.url);
    expect(cardOf(h.may(id, again)).reason).toBe(holds("MCP server db", "db"));
    // Results from before the connection was written down with them are nobody's own.
    const old = await h.chat();
    h.brings(old, "call_tool", { connector: "db", tool: "look" });
    expect(cardOf(h.may(old, again)).reason).toBe(holds("MCP server db", "db"));
  });

  it("counts something that was read from a server like a call of it", async () => {
    const h = await start();
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.chat();
    h.brings(id, "read", {});
    expect(sources(h, id)).toEqual([]);
    h.brings(id, "read", { connectorId: mail.id });
    expect(sources(h, id)).toEqual([{ name: "MCP server Mail", connectorId: mail.id }]);
    expect(h.may(id, mail.id)).toEqual({ ok: true });
    expect(cardOf(h.may(id, board.id)).reason).toBe(holds("MCP server Mail", "Board"));
  });

  it("asks for pages of the web first, and a tick for one question does not settle the other", async () => {
    const h = await start();
    const board = await h.connect("Board");
    const id = await h.chat();
    await h.attach(id);
    await h.agree(id, h.may(id, board.id, "look"), true);
    expect(h.may(id, board.id, "look")).toEqual({ ok: true });
    h.space.storeFor(id).update(id, { webText: true });
    const web = h.may(id, board.id, "look");
    expect(cardOf(web).reason).toContain("web pages");
    h.space.storeFor(id).update(id, { consents: [] });
    await h.agree(id, web, true);
    expect(cardOf(h.may(id, board.id, "look")).reason).toBe(holds("file report.txt", "Board"));
  });

  it("asks in agent work, whose workspace is the person's own", async () => {
    const h = await start();
    const board = await h.connect("Board");
    const id = await h.agent();
    expect(cardOf(h.may(id, board.id)).reason).toBe(holds("workspace Garden", "Board"));
  });
});

describe("a tool that asks anyway", () => {
  it("shows one card with the sentence before its own reason, without a tick and without \"always\"", async () => {
    const h = await start();
    const board = await h.connect("Board");
    const id = await h.chat();
    h.services.connectors.setTool(h.space.id, board.id, "post", "ask");
    expect(await h.calls(id, "board.post")).toMatchObject([{ reason: "Can post at the board.", rule: "board.post" }]);
    await h.attach(id);
    const reason = `${holds("file report.txt", "Board")} Can post at the board.`;
    expect(await h.calls(id, "board.post", { allow: true, remember: true, always: true })).toMatchObject([{ reason, rule: null, remember: null }]);
    expect(h.space.conversation(id).consents).toEqual([]);
    // A tick on another tool of the server does not take the sentence away.
    await h.calls(id, "board.look", { allow: true, remember: true });
    expect(h.space.conversation(id).consents).toEqual([`leaving:mcp:${board.id}`]);
    expect(await h.calls(id, "board.post")).toMatchObject([{ reason, rule: null, remember: null }]);
    expect((await h.ada.call("connectors.list", {})).find((each) => each.id === board.id)?.tools.find((tool) => tool.name === "post")?.setting).toBe("ask");
  });
});

/** Runs one helper of a conversation, or of another helper, as the tools do. */
async function helps(h: Start, conversation: StoredConversation, task: Partial<OneTask>, stop = new AbortController()) {
  const context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask"> = { conversation, signal: stop.signal, outputCap: 1000, ask: async () => ({ kind: "permission", allow: true }) };
  return runOneOf(h.services)(h.space, context, { kind: "builder", text: "do it", files: null, id: "one", reports: false, ...task }, { signal: stop.signal, away: (wait) => wait() });
}
const readsMail = (request: FakeRequest): FakeReply => (stepsOf(request) ? { text: "Grace is ill." } : callsMcp("mail.look", "x"));
const delegates = (tasks: Record<string, unknown>[]) => (request: FakeRequest): FakeReply => (stepsOf(request) ? { text: "Over." } : { calls: [{ name: "delegate", args: { tasks } }] });
const gone = (h: Start) => expect(h.space.conversations.all().filter((each) => each.parentId)).toEqual([]);

describe("what a helper read", () => {
  it("counts for the conversation that gets its report, once the helper is gone, on that branch and in a fork", async () => {
    const h = await start();
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.agent();
    const { workspaceId } = h.space.conversation(id);
    const inMail = { name: "MCP server Mail", connectorId: mail.id };
    const before = h.space.storeFor(id).head(id);
    // The helper asks as well, because its conversation has a workspace.
    const cards = await h.go(id, (request) => (isHelper(request) ? readsMail(request) : delegates([{ id: "ask", helper: "builder", task: "read" }])(request)));
    expect(cards).toMatchObject([{ helper: { id: "ask", kind: "builder" }, reason: holds("workspace Garden", "Mail") }]);
    gone(h);
    expect(detailOf(h, id, "delegate")?.private).toEqual([inMail]);
    expect(JSON.stringify(detailOf(h, id, "delegate")?.reports)).not.toContain(mail.id);
    expect(sources(h, id, { workspaceId: workspaceId as string })).toEqual([inMail]);
    expect(cardOf(h.may(id, board.id)).reason).toBe(holds("workspace Garden, MCP server Mail", "Board"));
    expect(cardOf(h.may(id, mail.id)).reason).toBe(holds("workspace Garden", "Mail"));
    const fork = (await h.ada.call("conversations.fork", { id })).id;
    expect(sources(h, fork, { workspaceId: workspaceId as string })).toEqual([inMail]);
    h.space.storeFor(id).setHead(id, before);
    expect(sources(h, id, { workspaceId: workspaceId as string })).toEqual([]);
  });

  it("counts with the short form too", async () => {
    const h = await start();
    const mail = await h.connect("Mail");
    const id = await h.agent();
    await h.go(id, (request) => (isHelper(request) ? readsMail(request) : stepsOf(request) ? { text: "Over." } : { calls: [{ name: "delegate", args: { task: "read" } }] }));
    expect(detailOf(h, id, "delegate")).toMatchObject({ state: "done", private: [{ name: "MCP server Mail", connectorId: mail.id }] });
  });

  it("counts when the helper was stopped or failed after it had read", async () => {
    const h = await start();
    const mail = await h.connect("Mail");
    const id = await h.agent();
    const parent = h.space.conversation(id);
    const inMail = [{ name: "MCP server Mail", connectorId: mail.id }];
    const stop = new AbortController();
    h.server.model.script = (request) => { if (!stepsOf(request)) return callsMcp("mail.look", "x"); stop.abort(); return { text: "word ".repeat(50), delayMs: 50 }; };
    expect(await helps(h, parent, {}, stop)).toMatchObject({ state: "stopped", private: inMail });
    h.server.model.script = (request) => (stepsOf(request) ? { error: { status: 400, message: "no" } } as never : callsMcp("mail.look", "x"));
    expect(await helps(h, parent, {})).toMatchObject({ state: "failed", private: inMail });
    gone(h);

    // The whole call is stopped while the helper writes.
    h.server.model.script = (request) => (!isHelper(request) ? delegates([{ id: "ask", helper: "builder", task: "read" }])(request) : stepsOf(request) ? { text: "word ".repeat(400), delayMs: 50 } : callsMcp("mail.look", "x"));
    await h.ada.call("conversations.send", { id, text: "go" });
    await expect.poll(async () => (await h.ada.call("conversations.open", { id })).pending.length, { timeout: 10_000 }).toBe(1);
    const [request] = (await h.ada.call("conversations.open", { id })).pending;
    await h.ada.call("conversations.answer", { id, requestId: request?.id as string, answer: { kind: "permission", allow: true } });
    await expect.poll(() => h.server.model.requests.filter((each) => isHelper(each) && stepsOf(each) === 1).length, { timeout: 10_000 }).toBeGreaterThan(2);
    await h.ada.call("conversations.stop", { id });
    await h.ada.settled(id);
    expect(detailOf(h, id, "delegate")).toMatchObject({ reports: [{ state: "stopped" }], private: inMail });
    gone(h);
  });

  it("counts for the helper that gets its report, and through that one for the conversation, but not for its neighbour", async () => {
    const h = await start();
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.agent();
    const tasks = [{ id: "ask", helper: "builder", task: "[ask] read", files: ["a.txt"] }, { id: "beside", helper: "builder", task: "[beside] post", files: ["b.txt"], needs: [] }, { id: "join", helper: "joiner", task: "[join] post", needs: ["ask"] }];
    const cards = await h.go(id, (request) => (!isHelper(request) ? delegates(tasks)(request) : briefOf(request).includes("[ask]") ? readsMail(request) : stepsOf(request) ? { text: "Posted." } : callsMcp("board.post", "x")));
    const reasonFor = (helper: string) => cards.find((card) => card.helper?.id === helper)?.reason;
    expect(reasonFor("join")).toBe(holds("workspace Garden, MCP server Mail", "Board"));
    expect(reasonFor("beside")).toBe(holds("workspace Garden", "Board"));
    expect(detailOf(h, id, "delegate")?.private?.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "MCP server Board", connectorId: board.id }, { name: "MCP server Mail", connectorId: mail.id }]);
  });

  it("goes up through a helper of a helper", async () => {
    const h = await start();
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.agent();
    const inMail = { name: "MCP server Mail", connectorId: mail.id };
    let inner: Awaited<ReturnType<typeof helps>> | undefined;
    h.server.model.script = (request) => (briefOf(request).includes("[inner]") ? readsMail(request) : { text: "Passed on." });
    const outer = await helps(h, h.space.conversation(id), {
      text: async (child) => {
        inner = await helps(h, child, { text: "[inner]", id: "two" });
        // As the tool that ran it writes it down.
        h.engine.append(h.space, child.id, "assistant", { text: "", reasoning: "", toolCalls: [{ id: "c", name: "delegate", arguments: "{}" }], model: "m", finish: "tools" });
        h.brings(child.id, "delegate", { reports: [], private: inner.private });
        expect(cardOf(h.may(child.id, board.id)).reason).toBe(holds("workspace Garden, MCP server Mail", "Board"));
        return "[outer]";
      },
    });
    expect(inner?.private).toEqual([inMail]);
    expect(outer).toMatchObject({ state: "done", private: [inMail] });
    gone(h);
  });

  it("holds what its conversation holds, and a tick on its card is kept in that conversation", async () => {
    const h = await start();
    const board = await h.connect("Board");
    const id = await h.chat();
    await h.attach(id);
    const { kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title } = h.space.conversation(id);
    const child = (parentId: string) => h.space.createConversation({ kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, title, parentId }).id;
    const helper = child(id), below = child(helper);
    for (const each of [helper, below]) expect(cardOf(h.may(each, board.id)).reason).toBe(holds("file report.txt", "Board"));
    await h.agree(below, h.may(below, board.id), true);
    expect([h.space.conversation(id).consents, h.space.conversation(below).consents]).toEqual([[`leaving:mcp:${board.id}`], []]);
    for (const each of [id, helper, below]) expect(h.may(each, board.id)).toEqual({ ok: true });
  });

  it("counts as something when it cannot be said what it was", async () => {
    const h = await start();
    const mail = await h.connect("Mail");
    const id = await h.agent();
    const unknown = { name: "what a helper read", connectorId: null };
    const { workspaceId } = h.space.conversation(id);
    h.server.model.script = () => ({ text: "Done." });
    const outcome = await helps(h, h.space.conversation(id), { text: async (child) => { h.space.storeFor(child.id).update(child.id, { projectId: "gone" }); return "do it"; } });
    expect(outcome.private).toEqual([unknown]);
    // Work from before this was written down.
    for (const [name, detail] of [["delegate", { reports: [{ id: "a" }] }], ["delegate", { task: "a", turns: 2, state: "done" }], ["activate_skill", { skill: "a", forked: true }]] as const) {
      const old = await h.agent();
      h.brings(old, name, detail);
      expect(sources(h, old)).toContainEqual(unknown);
    }
    h.brings(id, "activate_skill", { skill: "a" });
    h.brings(id, "delegate", { reports: [], private: [] });
    expect(sources(h, id, { workspaceId: workspaceId as string })).toEqual([]);
    expect(cardOf(h.may(id, mail.id)).reason).toBe(holds("workspace Garden", "Mail"));
  });
});

it("a skill that ran apart passes on what it read", async () => {
  const h = await start();
  const mail = await h.connect("Mail"), board = await h.connect("Board");
  const library = h.services.skills.library(h.space);
  const { stagingId } = library.stageFiles({ "digest/SKILL.md": new TextEncoder().encode("---\nname: digest\ndescription: Makes a digest.\ncontext: fork\n---\nRead the mail.") }, "digest");
  await library.install(stagingId, null);
  const id = await h.agent();
  await h.go(id, (request) => (isHelper(request) ? readsMail(request) : stepsOf(request) ? { text: "Over." } : { calls: [{ name: "activate_skill", args: { name: "digest" } }] }));
  expect(detailOf(h, id, "activate_skill")).toEqual({ skill: "digest", forked: true, private: [{ name: "MCP server Mail", connectorId: mail.id }] });
  gone(h);
  expect(cardOf(h.may(id, board.id)).reason).toBe(holds("workspace Garden, MCP server Mail", "Board"));
});

describe("what a caller leaves out", () => {
  it("is the named workspace and the files of the named project, and nothing else, also after a helper there has reported", async () => {
    const h = await start();
    const mail = await h.connect("Mail");
    const { projects } = h.services;
    const project = async (name: string, file: string) => { const { id } = projects.create(h.space, name, ""); await projects.addFile(h.space, id, file, Buffer.from("Roses at the wall.")); return id; };
    const roses = await project("Roses", "plan.md"), tulips = await project("Tulips", "plan.md");
    const id = await h.agent("Garden", { projectId: roses });
    const workspaceId = h.space.conversation(id).workspaceId as string;
    const without = { workspaceId, projectId: roses };
    await h.attach(id, "plan.md");
    expect(sources(h, id, without)).toEqual([{ name: "file plan.md", connectorId: null }]);
    expect(sources(h, id, { workspaceId }).map((each) => each.name)).toEqual(["file plan.md"]);

    const work = await h.agent("Shed", { projectId: roses });
    const own = { workspaceId: h.space.conversation(work).workspaceId as string, projectId: roses };
    const finds = { calls: [{ name: "find", args: { kind: "knowledge", query: "roses wall" } }] };
    await h.go(work, (request) => (!isHelper(request) ? delegates([{ id: "ask", helper: "builder", task: "read" }])(request) : stepsOf(request) === 0 ? finds : stepsOf(request) === 1 ? callsMcp("mail.look", "x") : { text: "Read." }));
    expect(privateMaterial(h.services, h.space, work)).toEqual(["workspace Shed", "MCP server Mail", "file plan.md"]);
    expect(sources(h, work, own)).toEqual([{ name: "MCP server Mail", connectorId: mail.id }]);
    expect(sources(h, work, { workspaceId }).map((each) => each.name)).toEqual(["workspace Shed", "MCP server Mail", "file plan.md"]);

    // What came from the project it was in before is not the named project's, whatever its files are called.
    const moved = await h.chat({ projectId: roses });
    await h.go(moved, (request) => (stepsOf(request) ? { text: "Read." } : finds));
    expect(sources(h, moved, { projectId: roses })).toEqual([]);
    await h.ada.call("conversations.update", { id: moved, projectId: tulips });
    expect(sources(h, moved, { projectId: tulips })).toEqual([{ name: "file plan.md", connectorId: null }]);
    const whole = await h.chat({ projectId: roses });
    await h.go(whole, () => ({ text: "Hello." }));
    await h.ada.call("conversations.update", { id: whole, projectId: tulips });
    expect(sources(h, whole, { projectId: tulips })).toEqual([{ name: "file of a project this was in", connectorId: null }]);
  });

  it("is still passed on when the conversation left the project while its helper read there", async () => {
    const h = await start();
    const { id: projectId } = h.services.projects.create(h.space, "Roses", "");
    await h.services.projects.addFile(h.space, projectId, "plan.md", Buffer.from("Roses at the wall."));
    const id = await h.agent("Garden", { projectId });
    h.server.model.script = () => ({ text: "Read." });
    expect((await helps(h, h.space.conversation(id), {})).private).toEqual([]);
    const outcome = await helps(h, h.space.conversation(id), { text: async () => { await h.ada.call("conversations.update", { id, projectId: null }); return "read"; } });
    expect(outcome.private).toEqual([{ name: "file plan.md", connectorId: null }]);
  });
});
