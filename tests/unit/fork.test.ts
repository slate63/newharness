import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());
const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
const sent = () => JSON.stringify(server.model.requests.at(-1)?.messages);
const texts = (view: Awaited<ReturnType<TestClient["settled"]>>) => view.events.flatMap((event) => (event.kind === "user" || event.kind === "assistant" ? [event.body.text] : []));

it("goes on with everything the original had, and leaves the original alone", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat", instructions: "Be brief." });
  const file = JSON.parse((await ada.http("POST", `/api/upload?conversation=${id}&name=notes.txt`, "the gate code is 4711")).body) as { id: string };
  let turn = 0;
  server.model.script = () => (turn++ === 0 ? { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Page", content: "first version" } }] } : { text: "Made it." });
  await ada.say(id, "read this and make a page", { attachments: [file.id] });
  server.model.script = () => ({ text: "Hello." });
  const folder = space().conversationFolder(id);
  mkdirSync(join(folder, "scratch"), { recursive: true });
  writeFileSync(join(folder, "scratch/a.txt"), "a");
  symlinkSync("/etc/hosts", join(folder, "scratch/link"));
  const before = await ada.call("conversations.open", { id });

  const fork = await ada.call("conversations.fork", { id });
  expect(fork).toMatchObject({ kind: "chat", instructions: "Be brief.", activity: "idle", pinned: false, title: `${before.conversation.title} (fork)` });
  const copied = await ada.call("conversations.open", { id: fork.id });
  expect(texts(copied)).toEqual(texts(before));
  const [item] = await ada.call("panel.list", { conversationId: fork.id });
  expect(await ada.call("panel.content", { conversationId: fork.id, id: item?.id as string })).toMatchObject({ content: "first version" });
  // What the model was told of the page and the file names the ones of the copy.
  const [old] = await ada.call("panel.list", { conversationId: id });
  expect(JSON.stringify(copied.events)).toContain(item?.id);
  for (const gone of [old?.id as string, file.id, ...before.events.map((event) => event.id)]) expect(JSON.stringify(copied)).not.toContain(gone);

  const view = await ada.say(fork.id, "and now?");
  expect(sent()).toContain("the gate code is 4711");
  expect(sent()).toContain("Made it.");
  expect(texts(view).at(-2)).toBe("and now?");
  expect(await ada.call("conversations.open", { id })).toMatchObject({ events: before.events, head: before.head });
  const copy = space().conversationFolder(fork.id);
  expect(readFileSync(join(copy, "scratch/a.txt"), "utf8")).toBe("a");
  // A link is copied as a link, never what it points to.
  expect(readdirSync(join(copy, "scratch"), { withFileTypes: true }).find((entry) => entry.name === "link")?.isSymbolicLink()).toBe(true);
  await ada.call("conversations.delete", { id });
  expect(existsSync(join(copy, "attachments/notes.txt"))).toBe(true);
  expect(texts(await ada.say(fork.id, "still there?")).at(-1)).toBe("Hello.");
});

it("can be made while the original works, from before the step it is in", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  server.model.script = (request) => (JSON.stringify(request.messages.at(-1)).includes("another way") ? { text: "Another way." } : { calls: [{ name: "ask_user", args: { question: "Which?" } }] });
  await ada.call("conversations.send", { id, text: "work" });
  await expect.poll(async () => (await ada.call("conversations.open", { id })).pending.length).toBe(1);
  const { id: fork } = await ada.call("conversations.fork", { id });
  expect(texts(await ada.say(fork, "another way"))).toEqual(["work", "another way", "Another way."]);
  expect((await ada.call("conversations.open", { id })).pending).toHaveLength(1);
  await ada.call("conversations.stop", { id });
  server.model.script = () => ({ text: "Hello." });
});

it("follows only the branch that is shown, keeps a summary, and stays incognito", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat", incognito: true });
  await ada.say(id, "one");
  const first = await ada.say(id, "two");
  await ada.call("conversations.send", { id, text: "two again", parentId: first.events.find((event) => event.kind === "user" && event.body.text === "two")?.parentId ?? null });
  await ada.settled(id);
  server.model.script = (request) => ({ text: JSON.stringify(request.messages.at(-1)).includes("about to be shortened") ? "SUMMARY OF IT" : "Hello." });
  await ada.call("conversations.compact", { id });
  await ada.say(id, "three");
  const fork = await ada.call("conversations.fork", { id });
  expect(fork.incognito).toBe(true);
  expect(space().conversations.has(fork.id)).toBe(false);
  expect(texts(await ada.call("conversations.open", { id: fork.id }))).not.toContain("two");
  await ada.say(fork.id, "four");
  expect(sent()).toContain("SUMMARY OF IT");
  expect(sent()).toContain("three");
  expect(sent()).not.toContain("two again");
});

it("asks for the password where the original runs without asking, and works in the same workspace", async () => {
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  const { id } = await ada.confirmed("conversations.create", { kind: "agent", workspaceId, mode: "auto-run" });
  await ada.say(id, "one");
  await expect(ada.call("conversations.fork", { id })).rejects.toMatchObject({ code: "password-required" });
  expect(await ada.confirmed("conversations.fork", { id })).toMatchObject({ workspaceId, mode: "auto-run", kind: "agent" });
});
