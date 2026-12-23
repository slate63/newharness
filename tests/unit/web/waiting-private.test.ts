import { describe, expect, it, vi } from "vitest";
import { webOf } from "../../../packages/core/src/online/web.ts";
import type { PermissionAsk } from "../../../packages/core/src/permissions/leaving.ts";
import { privateMaterial, privateSources } from "../../../packages/core/src/permissions/private-material.ts";
import type { Workspace } from "../../../packages/core/src/workspace/workspace.ts";
import type { PendingRequest } from "../../../packages/protocol/src/index.ts";
import { results, start } from "../../fixtures/assistant.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";

/** A server that can search the web, and the ways to have a file wait in a conversation. */
async function online() {
  const net = new FakeWeb();
  net.site("search.home", () => ({ headers: { "content-type": "application/json" }, body: JSON.stringify({ results: [] }) }), ["192.168.1.30"]);
  const { server, ada, play } = await start({ web: net });
  await ada.confirmed("web.saveSettings", { provider: "searxng", address: "http://search.home", allowPrivate: true });
  const { services } = server.core, { engine } = services;
  const space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const chat = async (more: { incognito?: boolean } = {}) => (await ada.call("conversations.create", { kind: "chat", web: true, ...more })).id;
  const agent = async () => (await ada.call("conversations.create", { kind: "agent", web: true, workspaceId: (await ada.call("workspaces.create", { name: "Garden", kind: "scratch" })).id })).id;
  const attach = async (id: string, name = "report.txt", text = "The roses cost 400.") => (JSON.parse((await ada.http("POST", `/api/upload?conversation=${id}&name=${encodeURIComponent(name)}`, text)).body) as { id: string }).id;
  const takeAway = (conversationId: string, id: string) => ada.call("attachments.remove", { conversationId, id });
  const fork = async (id: string) => (await ada.call("conversations.fork", { id })).id;
  /** The model makes one call after a message. The answer has the cards that came, each of which is agreed to. */
  const calls = async (id: string, name: string, args: object): Promise<{ text: string; ok: boolean; cards: string[] }> => {
    play({ calls: [{ name, args }] });
    const cards = new Map<string, string>();
    await ada.call("conversations.send", { id, text: "go" });
    for (;;) {
      const view = await ada.call("conversations.open", { id });
      if (view.conversation.activity === "idle") { const { text = "", ok = false } = results(view).at(-1) ?? {}; return { text, ok, cards: [...cards.values()] }; }
      const request: PendingRequest | undefined = view.pending[0];
      if (request?.kind === "permission" && !cards.has(request.id)) {
        cards.set(request.id, request.reason);
        await ada.confirmed("conversations.answer", { id, requestId: request.id, answer: { kind: "permission", allow: true } });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  /** A call and what came of it, as the history keeps it. Without a result it is still under way. */
  const history = (id: string, name: string, args: object, result?: { ok?: boolean; text?: string; summary?: string; detail?: object }) => {
    engine.append(space, id, "assistant", { text: "", reasoning: "", toolCalls: [{ id: "call_0", name, arguments: JSON.stringify(args) }], model: "m", finish: "tools" });
    if (result) engine.append(space, id, "tool", { callId: "call_0", name, ok: true, text: "text", summary: "", ...result });
  };
  const names = (id: string) => privateMaterial(services, space, id);
  /** What the card of a search would give as its reason. Empty when it would not ask. */
  const asked = (id: string): string => {
    const answer = webOf(services).guard?.maySearch(space, id, "rose prices");
    return answer && "ask" in answer ? (answer.ask as PermissionAsk).reason : "";
  };
  return { ada, services, engine, space, chat, agent, attach, takeAway, fork, calls, history, names, asked };
}
const reason = "This conversation holds your own material: file report.txt.";
const read = { path: "/attachments/report.txt" };

describe("a file that waits to be sent", () => {
  it("still makes a search ask once the model has read it and the person has taken it away", async () => {
    const { chat, attach, takeAway, calls, names } = await online();
    const id = await chat();
    const file = await attach(id);
    expect(await calls(id, "read", read)).toMatchObject({ ok: true, text: expect.stringContaining("The roses cost 400."), cards: [] });
    await takeAway(id, file);
    expect(names(id)).toEqual(["file report.txt"]);
    expect((await calls(id, "find", { kind: "web", query: "rose prices" })).cards).toEqual([expect.stringContaining(reason)]);
  });

  it("makes no card when it was not read and is taken away", async () => {
    const { chat, attach, takeAway, calls, names } = await online();
    const id = await chat();
    const [file, other] = [await attach(id), await attach(id, "plan.txt")];
    await calls(id, "read", { path: "/attachments/plan.txt" });
    await calls(id, "read", { path: "/attachments/report.txt.txt" });
    await takeAway(id, file);
    expect(names(id)).toEqual(["file plan.txt"]);
    await takeAway(id, other);
    expect(names(id)).toEqual(["file plan.txt"]);

    const clean = await chat();
    await calls(clean, "read", read);
    await takeAway(clean, await attach(clean));
    expect(names(clean)).toEqual([]);
    expect((await calls(clean, "find", { kind: "web", query: "rose prices" })).cards).toEqual([]);
  });

  it("counts in a fork made before it was sent, and in a fork of that one, only when it was read", async () => {
    const { chat, attach, takeAway, fork, calls, names, asked } = await online();
    const id = await chat();
    const file = await attach(id);
    await attach(id, "unread.txt");
    await calls(id, "read", read);
    const waiting = await fork(id);
    expect(names(waiting)).toEqual(["file report.txt"]);
    expect((await calls(waiting, "find", { kind: "web", query: "rose prices" })).cards).toEqual([expect.stringContaining(reason)]);
    await takeAway(id, file);
    for (const each of [await fork(id), await fork(waiting)]) expect(asked(each)).toContain(reason);
  });

  it("counts in an incognito chat too", async () => {
    const { chat, attach, takeAway, fork, calls, asked } = await online();
    const id = await chat({ incognito: true });
    const file = await attach(id);
    await calls(id, "read", read);
    await takeAway(id, file);
    expect([asked(id), asked(await fork(id))]).toEqual([expect.stringContaining(reason), expect.stringContaining(reason)]);
  });

  it("counts by the name it was given, also when its text was read, and on another branch", async () => {
    const { space, chat, attach, takeAway, history, names } = await online();
    const id = await chat();
    const file = await attach(id, "Übersicht.txt");
    history(id, "read", { path: "../attachments/Übersicht.txt" }, { detail: { path: "/attachments/Übersicht.txt" } });
    space.storeFor(id).setHead(id, null);
    await takeAway(id, file);
    expect(names(id)).toEqual(["file Übersicht.txt"]);
  });

  it("counts when it is taken away while the call that reads it is under way", async () => {
    const { chat, attach, takeAway, history, names } = await online();
    for (const [name, args, counts] of [["read", { path: "../attachments/report.txt" }, true], ["run", { command: "cat /attachments/*" }, true], ["read", { path: "notes.txt" }, false], ["ask_user", { question: "Which?" }, false]] as const) {
      const id = await chat();
      const file = await attach(id);
      history(id, name, args);
      await takeAway(id, file);
      expect(names(id), JSON.stringify(args)).toEqual(counts ? ["file report.txt"] : []);
    }
  });

  it("counts when a search showed lines of it, not when it only named it or found nothing", async () => {
    const { chat, attach, takeAway, history, names } = await online();
    const cases: [object, Parameters<typeof history>[3], boolean][] = [
      [{ mode: "content", pattern: "rose", path: "/attachments" }, { text: "/attachments/report.txt:1:The roses", detail: { count: 1 } }, true],
      [{ mode: "content", pattern: "rose", path: "/attachments" }, { text: "/attachments/plan.txt:1:The roses", detail: { count: 1 } }, false],
      [{ mode: "content", pattern: "report.txt", path: "/attachments" }, { text: "Nothing matches report.txt.", detail: { count: 0 } }, false],
      [{ mode: "names", pattern: "*", path: "/attachments" }, { text: "/attachments/report.txt", detail: { count: 1 } }, false],
      [{ mode: "content", pattern: "rose" }, { text: "report.txt:1:The roses", detail: { count: 1 } }, false],
    ];
    for (const [args, result, counts] of cases) {
      const id = await chat();
      const file = await attach(id);
      history(id, "search", args, result);
      await takeAway(id, file);
      expect(names(id), JSON.stringify(args)).toEqual(counts ? ["file report.txt"] : []);
    }
  });

  it("counts when a command ran while it was there, because nobody can say what the command read", async () => {
    const { chat, attach, takeAway, history, names } = await online();
    const command = { command: "python3 count.py" };
    const after: [object, Parameters<typeof history>[3], boolean][] = [
      [command, { detail: { ...command, exitCode: 0 } }, true],
      [command, { ok: false, summary: "did not run", text: "Stopped by the user before it finished." }, true],
      [command, { ok: false, detail: { ...command, notAllowed: true } }, false],
      [command, { ok: false, summary: "invalid call", detail: { invalid: true } }, false],
      [{ handle: "b1" }, { summary: "stop b1" }, false],
      [{}, { ok: false, summary: "no command" }, false],
    ];
    for (const [args, result, counts] of after) {
      const id = await chat();
      const file = await attach(id);
      history(id, "run", args, result);
      await takeAway(id, file);
      expect(names(id), JSON.stringify(result)).toEqual(counts ? ["file report.txt"] : []);
    }
    // One that had ended before the file came read nothing of it. One in the background can go on.
    for (const [detail, counts] of [[{ ...command, exitCode: 0 }, false], [{ ...command, handle: "b1", outputPath: "/spill/b1" }, true]] as const) {
      const id = await chat();
      history(id, "run", command, { detail });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await takeAway(id, await attach(id));
      expect(names(id), JSON.stringify(detail)).toEqual(counts ? ["file report.txt"] : []);
    }
  });

  it("counts when the call had small slips that were mended", async () => {
    const { engine, space, chat, attach, takeAway, names } = await online();
    const twice = (args: object) => JSON.stringify(JSON.stringify(args));
    const command = { command: "cat /attachments/*" };
    for (const [name, given, detail] of [["run", twice(command), command], ["functions.run", JSON.stringify(command)], ["Read", twice(read)], ["read", '{"path": "/attachments/report.txt",}']] as const) {
      const id = await chat();
      const file = await attach(id);
      engine.append(space, id, "assistant", { text: "", reasoning: "", toolCalls: [{ id: "call_0", name, arguments: given }], model: "m", finish: "tools" });
      if (detail) engine.append(space, id, "tool", { callId: "call_0", name, ok: true, text: "text", summary: "", detail });
      await takeAway(id, file);
      expect(names(id), `${name} ${given}`).toEqual(["file report.txt"]);
    }
  });

  it("counts when a skill ran its commands while it was there", async () => {
    const { services, space, chat, attach, takeAway, fork, names } = await online();
    const library = services.skills.library(space);
    const { stagingId } = library.stageFiles({ "count/SKILL.md": new TextEncoder().encode("---\nname: count\ndescription: Counts.\n---\nCosts: !`cat /attachments/*`") }, "count");
    const skill = library.update(library.install(stagingId, null).id, { loadConsent: true });
    const real = services.workspaces.for.bind(services.workspaces);
    vi.spyOn(services.workspaces, "for").mockImplementation((user, conversation) => {
      const workspace = real(user, conversation);
      return Object.defineProperties(Object.create(workspace) as Workspace, { commands: { value: { engine: "sandbox" } }, run: { value: async () => ({ output: "The roses cost 400." }) } });
    });
    const id = await chat();
    const file = await attach(id);
    expect(await services.skills.activate(space, space.conversation(id), library.get(skill.id), "", "user")).toContain("Costs: The roses cost 400.");
    expect(names(await fork(id))).toEqual(["file report.txt"]);
    await takeAway(id, file);
    expect(names(id)).toEqual(["file report.txt"]);
    // One that comes afterwards was not there.
    await takeAway(id, await attach(id, "later.txt"));
    expect(names(id)).toEqual(["file report.txt"]);
  });

  it("is not passed on as read by a helper that only worked while it waited", async () => {
    const { services, space, agent, attach, takeAway, history } = await online();
    const id = await agent();
    const file = await attach(id);
    const own = space.conversation(id);
    const { kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions } = own;
    const helper = space.createConversation({ kind, pinned, incognito, projectId, workspaceId, model, window, effort, mode, instructions, parentId: id }).id;
    const reported = () => privateSources(services, space, helper, { workspaceId: workspaceId as string, unread: true });
    // The helper itself still asks, as its conversation does.
    expect(privateMaterial(services, space, helper)).toContain("file report.txt");
    expect(reported()).toEqual([]);
    history(id, "read", read, { detail: { path: "/attachments/report.txt" } });
    expect(reported()).toEqual([{ name: "file report.txt", connectorId: null }]);
    await takeAway(id, file);
    expect(reported()).toEqual([{ name: "file report.txt", connectorId: null }]);
  });
});
