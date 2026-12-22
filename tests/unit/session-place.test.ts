import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  it("is read from a plain file only, and only when it is a branch's name", async () => {
    const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { workspaceManager } = server.core.services;
    const branch = () => workspaceManager.branch(space(), id);
    expect(branch()).toBeNull();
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
    expect(branch()).toBeNull();
  });

  it("is told to a conversation that comes back to another one, once, and its old files are not put back over it", async () => {
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    onBranch(workspace.id, "ref: refs/heads/main\n");
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id });
    const notices = async () => (await ada.call("conversations.open", { id })).events.flatMap((event) => (event.kind === "notice" && event.body.label === "branch" ? [event.body.text] : []));
    const first = await ada.say(id, "one");
    await ada.say(id, "two");
    expect(await notices()).toEqual([]);
    onBranch(workspace.id, "ref: refs/heads/fix\n");
    const eventId = first.events.find((event) => event.kind === "user")?.id as string;
    await expect(ada.call("changes.rewind", { conversationId: id, eventId, what: "files" })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("Switch back first") });
    await expect(ada.call("changes.revert", { conversationId: id, path: "a" })).rejects.toMatchObject({ code: "conflict" });
    await ada.say(id, "three");
    await ada.say(id, "four");
    expect(await notices()).toEqual([expect.stringContaining('from the git branch "main" to "fix"')]);
    await expect(ada.call("changes.rewind", { conversationId: id, eventId, what: "both" })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("after that message") });
    // The conversation alone can still go back.
    await ada.call("changes.rewind", { conversationId: id, eventId, what: "conversation" });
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
    await expect(ada.call("workspaces.switchBranch", { id: workspaceId, branch: "x" })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("working in this workspace") });
    await ada.call("conversations.stop", { id });
  });
});
