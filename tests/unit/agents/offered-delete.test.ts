import { lstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { member, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** Somebody's own folder, as it is before the server is told of it. */
function realFolder() {
  const root = mkdtempSync(join(tmpdir(), "nh-offered-"));
  const papers = join(root, "papers");
  for (const path of [".git", "sub", "empty", "@eaDir"]) mkdirSync(join(papers, path), { recursive: true });
  for (const [path, text] of [["a.txt", "one"], [".git/config", "[core]\n"], ["sub/b.txt", "two two"], ["@eaDir/a.txt", "x"], [".envrc", "mine"]] as const) writeFileSync(join(papers, path), text);
  return { root, papers };
}
/** Every name with its kind, size, rights and times, the folder itself included. */
const listing = (folder: string) => ["", ...(readdirSync(folder, { recursive: true }) as string[]).sort()].map((path) => {
  const { mode, size, mtimeMs, ctimeMs, ino } = lstatSync(join(folder, path));
  return { path, mode, size, mtimeMs, ctimeMs, ino };
});
const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;
const offer = (ada: TestClient, people: string[]) => ada.confirmed("folders.save", { name: "papers", writable: true, people });
const make = (client: TestClient, name = "Papers") => client.call("workspaces.create", { name, kind: "offered", offered: "papers" });
const spaceOf = async (server: TestServer, client: TestClient) => server.core.services.spaces.get(await idOf(client));

describe("the files of an offered folder stay as they are", () => {
  it("whatever is deleted: a workspace, a project, a conversation, an account or the offer", async () => {
    const { root, papers } = realFolder();
    const { server, ada } = await start({ env: { NH_OFFERED_DIR: root } });
    const [bob, eve] = [await member(server, ada), await member(server, ada, "eve")];
    const people = await Promise.all([ada, bob, eve].map(idOf));
    await offer(ada, people);
    // Saving tries whether the server may write, so what counts is how the folder is after it.
    const before = listing(papers);
    const same = (when: string) => expect(listing(papers), when).toEqual(before);

    const first = await make(ada);
    same("made");
    const project = await ada.call("projects.create", { name: "P" });
    await ada.call("projects.update", { id: project.id, workspaceId: first.id });
    server.model.script = () => ({ text: "Hello." });
    const talk = await ada.call("conversations.create", { kind: "agent", workspaceId: first.id, projectId: project.id });
    await ada.say(talk.id, "hello");
    same("after a turn");
    await ada.call("conversations.delete", { id: talk.id });
    same("conversation deleted");
    await ada.call("conversations.create", { kind: "agent", workspaceId: first.id, projectId: project.id });
    await ada.call("projects.delete", { id: project.id, conversations: true });
    same("project deleted");
    await ada.call("workspaces.delete", { id: first.id });
    expect(await ada.call("workspaces.list", {})).toEqual([]);
    same("workspace deleted");

    for (const client of [bob, eve]) await client.call("conversations.create", { kind: "agent", workspaceId: (await make(client)).id });
    // The connection ends with the account, sometimes before the answer.
    await bob.confirmed("account.deleteEverything", { username: "bob" }).catch(() => undefined);
    await expect.poll(async () => (await ada.call("users.list", {})).map(({ username }) => username).sort()).toEqual(["ada", "eve"]);
    same("a member deleted everything");
    await ada.confirmed("users.delete", { id: people[2] as string, username: "eve" });
    same("an account was deleted");

    const last = await make(ada);
    await offer(ada, []);
    same("offered no more");
    await ada.call("workspaces.delete", { id: last.id });
    same("the workspace of a folder that is offered no more was deleted");
    expect(await ada.call("workspaces.list", {})).toEqual([]);
  }, 60_000);

  it("over a restart, a count, the upkeep and a look at the storage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-again-"));
    const { root, papers } = realFolder();
    const env = { NH_OFFERED_DIR: root, NH_DATABASE_DIR: join(dir, "database") };
    const first = await startTestServer({ dir, env });
    const ada = await first.administrator();
    await offer(ada, [await idOf(ada)]);
    const before = listing(papers);
    const { id } = await make(ada);
    const space = await spaceOf(first, ada);
    const { workspaceManager } = first.core.services;
    workspaceManager.measureAfterWork(space, id);
    expect(await workspaceManager.measure(space, id)).toBe(0);
    await ada.call("account.storage", {});
    await first.stop();
    const second = await startTestServer({ dir, env });
    try { expect(second.core.services.workspaceManager.folder(second.core.services.spaces.get(space.id), id)).toBe(papers); } finally { await second.stop(); }
    expect(listing(papers)).toEqual(before);
  }, 60_000);
});

it("only a folder right below the person's own place is ever removed", async () => {
  const { root, papers } = realFolder();
  const { server, ada } = await start({ env: { NH_OFFERED_DIR: root } });
  const { workspaceManager } = server.core.services;
  const space = await spaceOf(server, ada);
  await offer(ada, [space.id]);
  const before = listing(papers);
  const own = await ada.call("workspaces.create", { name: "own", kind: "scratch" });
  const place = join(workspaceManager.folder(space, own.id), "..");
  mkdirSync(join(place, "..", "other"));
  writeFileSync(join(place, "..", "other", "kept.txt"), "kept");
  const change = (id: string, over: object, newId = id) => {
    const body = { ...JSON.parse(String(space.db.get("SELECT body FROM workspaces WHERE id = ?", id)?.body)), ...over };
    space.db.run("UPDATE workspaces SET id = ?, body = ? WHERE id = ?", newId, JSON.stringify(body), id);
  };
  // As after a mistake, or by somebody's hand in the database.
  for (const id of ["..", ".", "../other", "", papers, `../../../${papers}`]) {
    const made = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    change(made.id, {}, id);
    await workspaceManager.delete(space, id);
    expect(workspaceManager.has(space, id), id).toBe(false);
  }
  const offered = await make(ada);
  change(offered.id, { kind: "clone" });
  await workspaceManager.delete(space, offered.id);
  change(own.id, { kind: "something" });
  await workspaceManager.delete(space, own.id);
  expect(readdirSync(join(place, "..", "other"))).toEqual(["kept.txt"]);
  expect(readdirSync(place)).toContain(own.id);
  expect(listing(papers)).toEqual(before);
  const scratch = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  await ada.call("workspaces.delete", { id: scratch.id });
  expect(readdirSync(place)).not.toContain(scratch.id);
});
