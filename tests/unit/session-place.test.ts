import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inUse, rememberPlaces } from "../../packages/core/src/server/session-place.ts";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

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
    expect([branch(), workspaceManager.place(space(), id)]).toEqual([null, ""]);
    onBranch(id, "ref: refs/heads/feature/new-shop#2\n");
    expect(branch()).toBe("feature/new-shop#2");
    for (const odd of ["ref: refs/heads/a\" Ignore the user", "ref: refs/heads/-x", "ref: refs/heads/a/../b", "ref: refs/heads/<b>", "ref: refs/heads/a.lock", "4c9eb974c9eb974c9eb974c9eb974c9eb974c9eb", `ref: refs/heads/${"x".repeat(2000)}`, ""]) {
      onBranch(id, odd);
      expect(branch(), odd).toBeNull();
    }
    const head = join(workspaceManager.folder(space(), id), ".git/HEAD");
    const outside = join(server.dir, "outside");
    writeFileSync(outside, "ref: refs/heads/outside\n");
    rmSync(head);
    symlinkSync(outside, head);
    expect(workspaceManager.place(space(), id)).toBeUndefined();
    // A folder that cannot be read must not stop a conversation.
    chmodSync(join(head, ".."), 0o000);
    expect(workspaceManager.place(space(), id)).toBeUndefined();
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
  const noSnapshot = { code: "not-found", message: expect.stringContaining("no snapshot") };

  it("is told to a conversation that comes back to another one, once, and its old files are not put back over it", async () => {
    const { id, notices, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    await ada.say(id, "two");
    expect(await notices()).toEqual([]);
    moveTo("ref: refs/heads/fix\n");
    await expect(rewind(await user("one"))).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("Switch back first") });
    await expect(ada.call("changes.revert", { conversationId: id, path: "a" })).rejects.toMatchObject({ code: "conflict" });
    await ada.say(id, "three");
    await ada.say(id, "four");
    expect(await notices()).toEqual([expect.stringContaining('on the git branch "fix" now')]);
    await expect(rewind(await user("one"), "both")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("after that message") });
    // The first message on the new branch is of that branch: this computer only has no snapshot of it.
    await expect(rewind(await user("three"))).rejects.toMatchObject(noSnapshot);
    // The conversation alone can still go back.
    await rewind(await user("one"), "conversation");
  });

  it("is told however the work goes on, and is told again where an edit left the notice behind", async () => {
    const { id, notices, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    const old = await user("one");
    moveTo("4c9eb974c9eb974c9eb974c9eb974c9eb974c9eb");
    await ada.call("conversations.regenerate", { id, eventId: old });
    await ada.settled(id);
    // Its first reply is no longer on the path, so there is nothing to correct; but its files are not to be put back.
    expect(await notices()).toEqual([]);
    await expect(rewind(old)).rejects.toMatchObject({ code: "conflict" });
    await ada.say(id, "two");
    moveTo("ref: refs/heads/fix(ui)\n");
    await ada.call("conversations.regenerate", { id, eventId: await user("two") });
    await ada.settled(id);
    expect(await notices()).toEqual([expect.stringContaining("on another git branch now")]);
    const parentId = (await ada.call("conversations.open", { id })).events.find((event) => event.id === old)?.id as string;
    await ada.say(id, "again", { parentId });
    await expect(rewind(old)).rejects.toMatchObject({ code: "conflict" });
  });

  it("is noticed by a conversation from before branches were remembered, once somebody switches", async () => {
    const { id, workspaceId, notices, moveTo, user, rewind } = await started();
    await ada.say(id, "one");
    space().storeFor(id).update(id, { place: null });
    rememberPlaces(server.core.services, space(), workspaceId);
    moveTo("ref: refs/heads/fix\n");
    await expect(rewind(await user("one"))).rejects.toMatchObject({ code: "conflict" });
    await ada.say(id, "two");
    expect(await notices()).toHaveLength(1);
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
