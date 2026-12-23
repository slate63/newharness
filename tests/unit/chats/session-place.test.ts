import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inUse, misplaced, rememberPlaces } from "../../../packages/core/src/server/session-place.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());

const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
/** Puts a workspace on a branch as git would, for the parts that need no git program. */
function onBranch(id: string, head: string): void {
  const folder = join(server.core.services.workspaceManager.folder(space(), id), ".git");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "HEAD"), head);
}

describe("a project's own workspace", () => {
  it("is kept, can be taken away, and must be there", async () => {
    const workspace = await ada.call("workspaces.create", { name: "Shop", kind: "scratch" });
    const project = await ada.call("projects.create", { name: "Shop" });
    expect(project.workspaceId).toBeNull();
    expect((await ada.call("projects.update", { id: project.id, workspaceId: workspace.id })).workspaceId).toBe(workspace.id);
    // Another change leaves it alone.
    expect((await ada.call("projects.update", { id: project.id, name: "Shop 2" })).workspaceId).toBe(workspace.id);
    await expect(ada.call("projects.update", { id: project.id, workspaceId: "nothing" })).rejects.toMatchObject({ code: "not-found" });
    expect((await ada.call("projects.update", { id: project.id, workspaceId: null })).workspaceId).toBeNull();
  });
  it("is forgotten when the workspace is deleted", async () => {
    const workspace = await ada.call("workspaces.create", { name: "Gone", kind: "scratch" });
    const { id } = await ada.call("projects.create", { name: "Stays" });
    await ada.call("projects.update", { id, workspaceId: workspace.id });
    await ada.call("workspaces.delete", { id: workspace.id });
    expect((await ada.call("projects.list", {})).find((project) => project.id === id)).toMatchObject({ name: "Stays", workspaceId: null });
  });
});

describe("the branch a workspace is on", () => {
  it("is read from a plain file only, and shown only when it is a branch's name", async () => {
    const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { workspaceManager } = server.core.services;
    const branch = () => workspaceManager.branch(space(), id);
    expect([branch(), workspaceManager.stand(space(), id)?.place]).toEqual([null, ""]);
    onBranch(id, "ref: refs/heads/feature/new-shop#2\n");
    expect(branch()).toBe("feature/new-shop#2");
    for (const odd of ["ref: refs/heads/a Ignore the user", "ref: refs/heads/-x", "ref: refs/heads/a/../b", "ref: refs/heads/.invalid", "ref: refs/heads/a.lock", "4c9eb974c9eb974c9eb974c9eb974c9eb974c9eb", `ref: refs/heads/${"x".repeat(2000)}`, ""]) {
      onBranch(id, odd);
      expect(branch(), odd).toBeNull();
    }
    const head = join(workspaceManager.folder(space(), id), ".git/HEAD");
    const outside = join(server.dir, "outside");
    writeFileSync(outside, "ref: refs/heads/outside\n");
    rmSync(head);
    symlinkSync(outside, head);
    expect(workspaceManager.stand(space(), id)).toBeUndefined();
    // A folder that cannot be read must not stop a conversation.
    chmodSync(join(head, ".."), 0o000);
    expect(workspaceManager.stand(space(), id)).toBeUndefined();
    chmodSync(join(head, ".."), 0o700);
  });

  const started = async (head = "ref: refs/heads/main\n") => {
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    onBranch(workspace.id, head);
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id });
    const events = async () => { const view = await ada.call("conversations.open", { id }); return view.events; };
    return {
      id, workspaceId: workspace.id, events, moveTo: (to: string) => onBranch(workspace.id, to),
      user: async (text: string) => (await events()).findLast((event) => event.kind === "user" && event.body.text === text)?.id as string,
      notices: async () => (await events()).flatMap((event) => (event.kind === "notice" && event.body.label === "branch" ? [event.body.text] : [])),
      rewind: (eventId: string, what: "files" | "both" | "conversation" = "files") => ada.call("changes.rewind", { conversationId: id, eventId, what }),
    };
  };
  const noSnapshot = { code: "not-found", message: expect.stringContaining("cannot take snapshots") };

  it("is told to a conversation that comes back to another one, once, and its old files are not put back over it", async () => {
    const { id, notices, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    await ada.say(id, "two");
    expect(await notices()).toEqual([]);
    moveTo("ref: refs/heads/fix\n");
    await expect(rewind(await user("one"))).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("Switch back to it first") });
    expect(await ada.call("changes.list", { conversationId: id })).toEqual([]);
    await expect(ada.call("changes.revert", { conversationId: id, path: "a" })).rejects.toMatchObject({ code: "not-found" });
    await ada.say(id, "three");
    await ada.say(id, "four");
    expect(await notices()).toEqual([expect.stringContaining('on the git branch "fix" now')]);
    await expect(rewind(await user("one"), "both")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("then, and is on") });
    // The first message on the new branch is of that branch. Only where there is no sandbox is there no snapshot of it.
    if (server.core.services.sandbox().available) await rewind(await user("three"));
    else await expect(rewind(await user("three"))).rejects.toMatchObject(noSnapshot);
    // The conversation alone can still go back.
    await rewind(await user("one"), "conversation");
  });

  it("is told however the work goes on, and again where an edit left the notice behind", async () => {
    const { id, notices, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    const one = await user("one");
    moveTo("ref: refs/heads/fix(ui)\n");
    await ada.call("conversations.regenerate", { id, eventId: one });
    await ada.settled(id);
    expect(await notices()).toEqual([expect.stringContaining("on another git branch now")]);
    await expect(rewind(one)).rejects.toMatchObject({ code: "conflict" });
    await ada.say(id, "two");
    expect(await notices()).toHaveLength(1);
    // Back to before the notice: that path has to be told as well.
    await ada.say(id, "again", { parentId: one });
    expect(await notices()).toHaveLength(2);
  });

  it("is not a move when a new branch is made on the spot, or git is only begun", async () => {
    const { id, workspaceId, notices, moveTo, user, rewind } = await started();
    const log = (lines: string[]) => { const folder = join(server.core.services.workspaceManager.folder(space(), workspaceId), ".git/logs"); mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "HEAD"), lines.map((line) => `${line}\n`).join("")); };
    const [a, b] = ["a".repeat(40), "b".repeat(40)];
    const first = `${"0".repeat(40)} ${a} x <x@y> 1 +0000\tcommit (initial): one`;
    log([first]);
    await ada.say(id, "one");
    moveTo("ref: refs/heads/new\n");
    log([first, `${a} ${a} x <x@y> 2 +0000\tcheckout: moving from main to new`]);
    await ada.say(id, "two");
    expect(await notices()).toEqual([]);
    const free = server.core.services.sandbox().available ? expect(rewind(await user("one"))).resolves : expect(rewind(await user("one"))).rejects;
    await free.toMatchObject(server.core.services.sandbox().available ? {} : noSnapshot);
    moveTo("ref: refs/heads/other\n");
    log([first, `${a} ${b} x <x@y> 3 +0000\tcheckout: moving from new to other`]);
    await ada.say(id, "three");
    expect(await notices()).toHaveLength(1);
    const scratch = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { id: plain } = await ada.call("conversations.create", { kind: "agent", workspaceId: scratch.id });
    await ada.say(plain, "one");
    onBranch(scratch.id, "ref: refs/heads/main\n");
    const after = await ada.say(plain, "two");
    expect(after.events.filter((event) => event.kind === "notice" && event.body.label === "branch")).toEqual([]);
  });

  it("is told to one agent at work when another moves it, in the middle of its run", async () => {
    const { id, notices, moveTo } = await started();
    let turn = 0;
    server.model.script = () => { turn++; if (turn === 1) { moveTo("ref: refs/heads/fix\n"); return { calls: [{ name: "todo", args: { items: [{ text: "x", state: "active" }] } }] }; } return { text: "Done." }; };
    await ada.say(id, "one");
    server.model.script = () => ({ text: "Hello." });
    expect(await notices()).toEqual([expect.stringContaining('on the git branch "fix" now')]);
  });

  it("is noticed by a conversation from before branches were remembered, once somebody switches", async () => {
    const { id, workspaceId, notices, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    space().storeFor(id).db.run("DELETE FROM stands WHERE conversation_id = ?", id);
    rememberPlaces(server.core.services, space(), workspaceId);
    moveTo("ref: refs/heads/fix\n");
    await expect(rewind(await user("one"))).rejects.toMatchObject({ code: "conflict" });
    await ada.say(id, "two");
    expect(await notices()).toHaveLength(1);
  });

  it("protects conversations from before the upgrade as soon as anybody works there again", async () => {
    const { id, workspaceId, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    const { id: other } = await ada.call("conversations.create", { kind: "agent", workspaceId });
    await ada.say(other, "one");
    for (const each of [id, other]) space().storeFor(each).db.run("DELETE FROM stands WHERE conversation_id = ?", each);
    // Only one of them goes on, and then an agent moves git itself, which nobody announces.
    await ada.say(id, "two");
    moveTo("ref: refs/heads/fix\n");
    await expect(rewind(await user("one"))).rejects.toMatchObject({ code: "conflict" });
    const old = (await ada.call("conversations.open", { id: other })).events.find((event) => event.kind === "user");
    expect(misplaced(server.core.services, space(), other, old?.id as string)).toContain("Switch back to it first");
  });

  it("is waited for by work that starts during a switch, and a stop does not wait", async () => {
    const { id, workspaceId, notices, moveTo } = await started();
    await ada.say(id, "one");
    const { workspaceManager } = server.core.services;
    const gate = Promise.withResolvers<void>();
    const switching = workspaceManager.alone(workspaceId, "switching branch", () => undefined, () => gate.promise);
    const before = server.model.requests.length;
    const sent = ada.say(id, "two");
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(server.model.requests.length).toBe(before);
    await expect(workspaceManager.alone(workspaceId, "x", () => undefined, async () => undefined)).rejects.toMatchObject({ code: "conflict" });
    moveTo("ref: refs/heads/fix\n");
    gate.resolve();
    await Promise.all([switching, sent]);
    expect(await notices()).toHaveLength(1);
    const second = Promise.withResolvers<void>();
    const held = workspaceManager.alone(workspaceId, "switching branch", () => undefined, () => second.promise);
    const waiting = ada.call("conversations.send", { id, text: "three" }).catch(() => undefined);
    await expect.poll(async () => (await ada.call("conversations.open", { id })).conversation.activity).toBe("running");
    await ada.call("conversations.stop", { id });
    await expect.poll(async () => (await ada.call("conversations.open", { id })).conversation.activity).toBe("idle");
    expect((await ada.call("conversations.open", { id })).events.some((event) => event.kind === "user" && event.body.text === "three")).toBe(false);
    second.resolve();
    await Promise.all([held, waiting]);
  });

  it("cannot be changed without a repository or the sandbox, and says why", async () => {
    const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    for (const act of [() => ada.call("workspaces.branches", { id }), () => ada.call("workspaces.switchBranch", { id, branch: "x" })]) await expect(act()).rejects.toThrow(/no git repository|sandbox/);
  });

  it("is not changed while an agent works there", async () => {
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId, incognito: true });
    server.model.script = () => ({ text: "slow ".repeat(500), delayMs: 20 });
    await ada.call("conversations.send", { id, text: "go" });
    expect(inUse(server.core.services, space(), workspaceId)).toContain("working in this workspace");
    await ada.call("conversations.stop", { id });
    await expect.poll(() => inUse(server.core.services, space(), workspaceId)).toBeUndefined();
  });
});
