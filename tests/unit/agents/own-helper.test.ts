import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import type { StoredConversation } from "../../../packages/core/src/conversation/store.ts";
import { chooseModel } from "../../../packages/core/src/helpers/choice.ts";
import { mayUse, type OwnCopy } from "../../../packages/core/src/helpers/kinds.ts";
import { type OneTask, provideParts, runOneOf } from "../../../packages/core/src/helpers/run-one.ts";
import { placeOn } from "../../../packages/core/src/jobs/jobs.ts";
import { delegateTool } from "../../../packages/core/src/tools/delegate.ts";
import type { Ask, Tool, ToolContext } from "../../../packages/core/src/tools/tool.ts";
import { Engines } from "../../../packages/core/src/workspace/engines/engines.ts";
import { Workspaces } from "../../../packages/core/src/workspace/registry.ts";
import { FakeModel, type FakeReply, type FakeRequest } from "../../fixtures/fake-model.ts";
import { createHarness } from "../../fixtures/harness.ts";
import { briefOf, callsMcp, cardOf, startLeaving, stepsOf } from "../../fixtures/leaving.ts";

vi.setConfig({ testTimeout: 60_000 });

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
type Start = Awaited<ReturnType<typeof startLeaving>>;

const everything = ["read", "search", "find", "edit", "write", "run", "activate_skill", "call_tool"];
const own = (over: Partial<OwnCopy> = {}): OwnCopy => ({
  id: "h1", hash: "", brief: "You keep the garden.", tools: everything, writes: true, model: "inherit", effort: null, mode: null, skills: [], servers: [], maxTurns: 40, notes: "", keepsNotes: false, outside: false, ...over,
});
const call = (name: string, args: object): FakeReply => ({ calls: [{ name, args }] });
const system = (request: FakeRequest | undefined) => String(request?.messages[0]?.content);
const lastOf = (request: FakeRequest | undefined) => String(request?.messages.at(-1)?.content);

/** Runs one helper as the tools do, with what it asked and its conversation while it was there. */
async function helps(h: Start, id: string, copy: OwnCopy, script: (request: FakeRequest) => FakeReply, task: Partial<OneTask> = {}, stop = new AbortController()) {
  const asked: Ask[] = [];
  let child: StoredConversation | undefined;
  h.server.model.requests.length = 0;
  h.server.model.script = script;
  const context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask"> = {
    conversation: h.space.conversation(id), signal: stop.signal, outputCap: 1000, ask: async (request) => { asked.push(request); return { kind: "permission", allow: true }; },
  };
  const outcome = await runOneOf(h.services)(h.space, context, {
    kind: "gardener", own: copy, text: async (conversation) => { child = conversation; return "do it"; }, files: null, id: "one", reports: false, ...task,
  }, { signal: stop.signal, away: (wait) => wait() });
  return { outcome, asked, child: child as StoredConversation, requests: [...h.server.model.requests] };
}
const helperOf = (h: Start, id: string) => h.space.conversations.all().find((each) => each.parentId === id) as StoredConversation;
const mode = async (h: Start, id: string, wanted: "plan" | "ask" | "accept-edits" | "auto-run") => { await h.ada.confirmed("conversations.update", { id, mode: wanted }); };
const writes = (path: string) => call("write", { path, content: "x\n" });

describe("the rights of a helper that is not one of the five", () => {
  it("still asks before an edit when the work asks, whatever its file says", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    await mode(h, id, "ask");
    const { asked, child, requests } = await helps(h, id, own({ mode: "accept-edits" }), (request) => (stepsOf(request) ? { text: "Done." } : writes("a.txt")));
    expect(child.mode).toBe("ask");
    expect(asked).toMatchObject([{ tool: "write", helper: { id: "one", kind: "gardener" } }]);
    expect(system(requests[0])).toContain("You keep the garden.");
  });
  it("asks when its file wants that and the work does not, and follows the work to plan mode and back no further than that", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    await mode(h, id, "auto-run");
    const seen: string[] = [];
    const to = (wanted: "plan" | "auto-run") => { h.space.storeFor(id).update(id, { mode: wanted }); h.engine.passOnMode(h.space, id); };
    const { asked, requests } = await helps(h, id, own({ mode: "ask" }), (request) => {
      const step = stepsOf(request);
      if (step === 1) to("plan");
      if (step === 2) to("auto-run");
      seen.push(helperOf(h, id).mode);
      return step < 3 ? writes(`${step}.txt`) : { text: "Done." };
    });
    expect(seen).toEqual(["ask", "plan", "ask", "ask"]);
    expect(asked).toHaveLength(2);
    expect(lastOf(requests[2])).toContain("Plan mode");
  });
  it("follows a change of the mode that came before its first step", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const { asked } = await helps(h, id, own(), (request) => (stepsOf(request) ? { text: "Done." } : writes("a.txt")), {
      text: async () => { await mode(h, id, "ask"); return "do it"; },
    });
    expect(asked).toMatchObject([{ tool: "write" }]);
  });
  it("has only its own tools, and works by the copy it began with", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const copy = own({ tools: ["read", "find"], writes: false });
    const { child, requests } = await helps(h, id, copy, (request) => {
      copy.tools.push("write");
      copy.brief = "Something else.";
      return stepsOf(request) ? { text: "Done." } : writes("a.txt");
    });
    expect(requests[0]?.tools?.map((tool) => tool.function.name).toSorted()).toEqual(["find", "read"]);
    expect(lastOf(requests[1])).toContain("write");
    expect(child.helper?.own).toMatchObject({ brief: "You keep the garden.", tools: ["read", "find"] });
  });
  it("stops after its own number of steps", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    let count = 0;
    const { outcome, requests } = await helps(h, id, own({ maxTurns: 2 }), () => call("find", { kind: "skills", query: `thing ${++count}` }));
    expect(requests).toHaveLength(2);
    expect(outcome).toMatchObject({ state: "failed", text: expect.stringContaining("Paused after 2 steps") });
  });
});

describe("what its file names", () => {
  it("is replaced by the model of the work when it is not available, and the report begins with that", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const { outcome, child } = await helps(h, id, own({ model: "Office/qwen3", effort: "high" }), () => ({ text: "The report." }));
    expect(outcome.text).toBe("Used the main model, because Office/qwen3 is not available.\n\nThe report.");
    expect(child).toMatchObject({ model: h.space.conversation(id).model, effort: "high" });
  });
  it("skills are loaded before the first step, and the report names those that are missing or too long", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const library = h.services.skills.library(h.space);
    const add = async (name: string, body: string, top = "") => { const { stagingId } = library.stageFiles({ [`${name}/SKILL.md`]: new TextEncoder().encode(`---\nname: ${name}\ndescription: Does ${name}.\n${top}---\n${body}`) }, name); await library.install(stagingId, null); };
    await add("pruning", "Cut above a bud.");
    await add("hidden", "Nobody starts this.", "user-invocable: false\n");
    await add("long", "word ".repeat(8000));
    const { outcome, requests, child } = await helps(h, id, own({ skills: ["pruning", "gone", "hidden", "long"], tools: ["read"], writes: false }), () => ({ text: "The report." }));
    const first = JSON.stringify(requests[0]?.messages);
    expect(requests).toHaveLength(1);
    expect(first).toContain("Cut above a bud.");
    expect(first).not.toContain("Nobody starts this.");
    expect(first).not.toContain("word word");
    expect(outcome.text.split("\n")).toEqual([
      "The skill gone was not available.", "The skill hidden was not available.", "The skill long was left out, because the skills of one helper may take at most 5,000 tokens together.", "", "The report.",
    ]);
    expect(child.parentId).toBe(id);
    expect(h.space.conversation(id).skills).toEqual([]);
  });
  it("limits it to some MCP servers: another is not named, not found and not called", async () => {
    const h = await startLeaving(cleanup);
    const notes = await h.connect("Notes"), mail = await h.connect("Mail");
    h.services.connectors.setTool(h.space.id, mail.id, "look", "allow");
    const id = await h.agent();
    const steps = [call("find", { kind: "tools", query: "look at the board" }), callsMcp("mail.look", "x"), callsMcp("notes.look", "y"), callsMcp("newharness.server_status", "z")];
    const { outcome, requests } = await helps(h, id, own({ servers: ["notes", "Calendar"], tools: ["find", "call_tool"], writes: false }), (request) => steps[stepsOf(request)] ?? { text: "The report." });
    expect(system(requests[0])).toContain("you reach only: notes, Calendar.");
    expect(system(requests[0])).not.toMatch(/# Connected services|# Tools of MCP servers|mail/i);
    expect(lastOf(requests[1])).toContain("notes.look");
    expect(lastOf(requests[1])).not.toMatch(/mail/i);
    expect(lastOf(requests[2])).toContain('There is no MCP server tool named "mail.look".');
    expect(lastOf(requests[2])).not.toContain("mail.post");
    expect([mail.calls, notes.calls]).toEqual([[], ["look y"]]);
    expect(lastOf(requests[4])).toContain("There is no MCP server tool named");
    expect(outcome.text).toBe("The MCP server Calendar was not available.\n\nThe report.");
  });
  it("without such a limit it reaches all of them, when it may call tools", async () => {
    const h = await startLeaving(cleanup);
    const mail = await h.connect("Mail");
    const id = await h.agent();
    const { requests } = await helps(h, id, own({ tools: ["find", "call_tool"], writes: false }), (request) => (stepsOf(request) ? { text: "Done." } : callsMcp("mail.look", "x")));
    expect(system(requests[0])).toContain("# Connected services");
    expect(mail.calls).toEqual(["look x"]);
  });
  it("does not read a link of its conversation that came from a server it does not reach", async () => {
    const h = await startLeaving(cleanup);
    const mail = await h.connect("Mail");
    await h.connect("Notes");
    const id = await h.agent();
    h.brings(id, "call_tool", { connector: "Mail", connectorId: mail.id, tool: "look", links: [{ key: "abc", connectorId: mail.id, uri: "mail://1", title: "Letter" }] });
    const read = (request: FakeRequest): FakeReply => (stepsOf(request) ? { text: "Done." } : call("read", { path: "/links/abc" }));
    const limited = await helps(h, id, own({ servers: ["Notes"] }), read);
    expect(lastOf(limited.requests[1])).toContain("There is no link /links/abc in this conversation.");
    const free = await helps(h, id, own(), read);
    expect(lastOf(free.requests[1])).not.toContain("There is no link");
  });
});

describe("text from outside", () => {
  it("marks the conversation of a stranger's helper from its first step, that of one's own not, and any report marks the work", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const marked: boolean[] = [];
    const looks = () => { marked.push(holdsOutsideText(h.services, h.space, helperOf(h, id).id)); return { text: "The report." }; };
    await helps(h, id, own({ outside: true }), looks);
    await helps(h, id, own(), looks);
    expect(marked).toEqual([true, false]);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
    h.brings(id, "delegate", { reports: [], private: [] });
    expect(holdsOutsideText(h.services, h.space, id)).toBe(true);
  });
});

describe("what it read of the person's own", () => {
  const readsMail = (request: FakeRequest): FakeReply => (stepsOf(request) ? { text: "Grace is ill." } : callsMcp("mail.look", "x"));
  it.each(["done", "stopped"] as const)("counts for the conversation and for a second helper that gets its report, when it was %s", async (state) => {
    const h = await startLeaving(cleanup);
    const mail = await h.connect("Mail"), board = await h.connect("Board");
    const id = await h.agent();
    const stop = new AbortController();
    const first = await helps(h, id, own(), (request) => {
      if (state === "done" || !stepsOf(request)) return readsMail(request);
      stop.abort();
      return { text: "word ".repeat(50), delayMs: 50 };
    }, {}, stop);
    const inMail = [{ name: "MCP server Mail", connectorId: mail.id }];
    expect(first.outcome).toMatchObject({ state, private: inMail });
    const second = await helps(h, id, own(), (request) => (stepsOf(request) ? { text: "Posted." } : callsMcp("board.post", "x")), { reports: true, private: first.outcome.private ?? [] });
    expect(second.asked).toMatchObject([{ reason: expect.stringContaining("MCP server Mail") }]);
    h.brings(id, "delegate", { reports: [], private: first.outcome.private });
    expect(cardOf(h.may(id, board.id)).reason).toContain("MCP server Mail");
  });
});

describe("helpers on several model hosts", () => {
  /** Agent work whose first step hands on these tasks, on two model programs that each take one request at a time. */
  async function setup(tasks: { id: string; helper: string }[], answer: (id: string) => FakeReply) {
    const workspaces = new Workspaces(new Engines());
    let tools: Tool[] = [];
    /** The most that worked at the same time: for the work's own model, for the other, and in all. */
    const most = { main: 0, other: 0, all: 0 };
    const script = (request: FakeRequest): FakeReply => {
      const task = /^\[(\S+)\]/.exec(briefOf(request))?.[1];
      if (task) return answer(task);
      return stepsOf(request) ? { text: "Over." } : call("delegate", { tasks: tasks.map((each) => ({ ...each, task: `[${each.id}]` })) });
    };
    const h = await createHarness(script, { tools: (_space, conversation) => tools.filter((tool) => mayUse(conversation, tool.name)) }, new FakeModel(script));
    workspaces.agentFolder = (space) => { const folder = join(h.dir, "work", space.id); mkdirSync(folder, { recursive: true }); return folder; };
    h.connectFiles(workspaces);
    const tool = delegateTool(h.spaces, workspaces, () => h.engine, {
      progress: (_space, _id, now) => {
        const running = now?.tasks.filter((each) => each.state === "running").map((each) => each.helper) ?? [];
        const other = running.filter((helper) => helper === "abroad").length;
        Object.assign(most, { main: Math.max(most.main, running.length - other), other: Math.max(most.other, other), all: Math.max(most.all, running.length) });
      },
    });
    // The definition names the five. What this looks at is where the work goes, not who may be asked for.
    tools = [{ ...tool, parameters: z.object({ tasks: z.array(z.record(z.string(), z.unknown())) }) }];
    provideParts(h, {
      own: (_space, _conversation, name) => (name === "abroad" ? own({ model: "Other/fake-model", tools: ["read"], writes: false }) : undefined),
      chooseModel: (userId, named) => chooseModel(h.connections, userId, named), place: placeOn(h.connections), loadSkills: async () => ({ notices: [], problems: [] }), absentServers: async () => [],
    });
    const id = h.create({ kind: "agent", workspaceId: "w", window: "agent", mode: "accept-edits" }).id;
    return { ...h, id, most };
  }
  const helpersAsked = (model: FakeModel) => model.requests.flatMap((request) => /^\[(\S+)\]/.exec(briefOf(request))?.[1] ?? []);

  it("work side by side, while those on one host take turns", async () => {
    const slow = { text: "word ".repeat(30), delayMs: 20 };
    const h = await setup([{ id: "a", helper: "scout" }, { id: "b", helper: "scout" }, { id: "c", helper: "abroad" }, { id: "d", helper: "abroad" }], () => slow);
    await h.say(h.id, "go");
    expect(helpersAsked(h.model)).toEqual(["a", "b"]);
    expect(helpersAsked(h.other?.model as FakeModel)).toEqual(["c", "d"]);
    expect(h.most).toEqual({ main: 1, other: 1, all: 2 });
    const result = h.ada.storeFor(h.id).path(h.id).find((event) => event.kind === "tool");
    expect(result?.body).toMatchObject({ ok: true });
  });
  it("count on the host of the work when the one they name is gone", async () => {
    const h = await setup([{ id: "a", helper: "scout" }, { id: "b", helper: "abroad" }], () => ({ text: "word ".repeat(10), delayMs: 10 }));
    h.connections.save("ada", "shared", { id: h.other?.connection.id as string, name: "Other", kind: "llamacpp", address: "http://other:1", enabled: false });
    await h.say(h.id, "go");
    expect(helpersAsked(h.model)).toEqual(["a", "b"]);
    expect(helpersAsked(h.other?.model as FakeModel)).toEqual([]);
    const result = h.ada.storeFor(h.id).path(h.id).find((event) => event.kind === "tool");
    expect(JSON.stringify(result?.body)).toContain("Used the main model, because Other/fake-model is not available.");
  });
});
