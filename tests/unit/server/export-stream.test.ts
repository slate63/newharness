import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer, ada: TestClient, bob: TestClient, adaId: string, base: string;
const made: Record<string, string> = {};
const put = (path: string, content: string | Buffer = path) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
const inWorkspace = (name: string, path: string) => join(server.dir, "workspaces", adaId, made[name] as string, path);
beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "nh-export-"));
  server = await startTestServer({ script: () => ({ text: "A reply about zanzibar" }) });
  ada = await server.administrator();
  adaId = (await ada.call("server.info", {})).user.id;
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  for (const name of ["website", "other", "../..\\up"]) made[name] = (await ada.call("workspaces.create", { name, kind: "scratch" })).id;
  put(inWorkspace("website", ".env"), "KEY=1");
  put(inWorkspace("website", ".git/config"), Buffer.alloc(100));
  put(inWorkspace("website", "node_modules/a/b.js"), Buffer.alloc(200));
  put(inWorkspace("other", "timbuktu.txt"));
  put(inWorkspace("../..\\up", "in.txt"));
  const outside = join(base, "outside.txt");
  put(outside, "somebody else's words");
  symlinkSync(outside, inWorkspace("website", "away"));
}, 60_000);
afterAll(async () => { ada.close(); bob.close(); await server.stop(); rmSync(base, { recursive: true, force: true }); });

const folderOf = (name: string, id = made[name] as string) => `workspaces/${name}-${id.slice(0, 6)}`;
type Choice = Parameters<typeof ada.confirmed<"account.export">>[1];
/** What an export holds: each file with its text. */
async function exported(choice: Choice, client = ada): Promise<Map<string, string>> {
  const { ticket } = await client.confirmed("account.export", choice);
  const answer = await fetch(`${client.origin}/api/download/${ticket}`, { headers: { cookie: client.cookie } });
  expect(answer.status).toBe(200);
  const held = Object.entries(unzipSync(new Uint8Array(await answer.arrayBuffer())));
  return new Map(held.filter(([name]) => !name.endsWith("/")).map(([name, bytes]) => [name, Buffer.from(bytes).toString()]));
}

it("holds the chosen workspaces with their hidden files, and nothing of the others", async () => {
  const files = await exported({ workspaces: [made.website as string] });
  expect(files.get(`${folderOf("website")}/.env`)).toBe("KEY=1");
  expect(files.has(`${folderOf("website")}/.git/config`)).toBe(true);
  expect([...files.keys()].filter((name) => name.startsWith("workspaces/") && !name.startsWith(folderOf("website")))).toEqual([]);
  // Its name is among the person's items, as always; nothing that is in it is.
  expect([...files].flat().join("\n")).not.toContain("timbuktu");
  expect(files.get("left-out.txt")).toContain(`${folderOf("website")}/away: It is a link that may lead out of this folder.`);
  expect([...files.values()].join("\n")).not.toContain("somebody else's words");
});

it("holds all workspaces when none are named, without what was left out, and under names that lead nowhere else", async () => {
  const files = await exported({ leaveOut: ["git", "packages"] });
  const names = [...files.keys()].filter((name) => name.startsWith("workspaces/")).toSorted();
  expect(names).toEqual([`${folderOf("website")}/.env`, `${folderOf("other")}/timbuktu.txt`, `${folderOf("....up", made["../..\\up"])}/in.txt`].toSorted());
  expect([...(await exported({ workspaces: [] })).keys()].filter((name) => name.startsWith("workspaces/"))).toEqual([]);
});

it("says what is not in it, and holds nothing of a private conversation", async () => {
  const hidden = await ada.call("conversations.create", { kind: "chat", incognito: true });
  await ada.say(hidden.id, "kilimanjaro");
  await ada.http("POST", `/api/upload?conversation=${hidden.id}&name=kilimanjaro.txt`, "kilimanjaro");
  const files = await exported({});
  const all = [...files].flat().join("\n");
  expect(all).not.toContain("kilimanjaro");
  expect(all).not.toContain(hidden.id);
  const about = files.get("about.txt") ?? "";
  for (const words of [/^- Passwords and keys\.$/m, /^- Private conversations\.$/m, /^- Snapshots of workspaces/m, /^- Temporary files\.$/m, /^- .*MCP servers.* sign-ins\.$/m, /left-out\.txt/]) expect(about).toMatch(words);
  expect(about).not.toMatch(/their own pages/);
  await ada.call("conversations.close", { id: hidden.id });
});

it("says before how much it is, one workspace at a time, and only what is the person's own", async () => {
  await ada.say((await ada.call("conversations.create", { kind: "chat" })).id, "hello");
  const sizes = await ada.call("account.exportSizes", {});
  expect(sizes).toMatchObject({ gitBytes: 100, packageBytes: 200, whole: true });
  expect(Object.fromEntries(sizes.workspaces.map(({ name, files }) => [name, files]))).toEqual({ website: 3, other: 1, "../..\\up": 1 });
  expect(sizes.workspaces.find(({ name }) => name === "website")).toMatchObject({ id: made.website, bytes: 305, gitBytes: 100, packageBytes: 200 });
  expect(sizes.bytes).toBeGreaterThan(sizes.workspaces.reduce((sum, { bytes }) => sum + bytes, 0));
  const his = await bob.call("account.exportSizes", {});
  expect(his.workspaces).toEqual([]);
  expect(his.files).toBeLessThan(5);
});

it("asks for the password, and gives nobody somebody else's workspace", async () => {
  await expect(ada.call("account.export", {})).rejects.toMatchObject({ code: "password-required" });
  await expect(bob.confirmed("account.export", { workspaces: [made.website as string] })).rejects.toMatchObject({ code: "not-found" });
  const { ticket } = await ada.confirmed("account.export", {});
  expect((await fetch(`${bob.origin}/api/download/${ticket}`, { headers: { cookie: bob.cookie } })).status).toBe(404);
  // One at a time, whatever is packed.
  await expect(ada.confirmed("account.export", {})).rejects.toThrow("Another download is being packed for you.");
  await expect(ada.call("workspaces.download", { id: made.other as string })).rejects.toThrow("Another download is being packed for you.");
  await (await fetch(`${ada.origin}/api/download/${ticket}`, { headers: { cookie: ada.cookie } })).arrayBuffer();
});

it("goes on without a workspace whose folder is gone, and says so", async () => {
  const { id } = await ada.call("workspaces.create", { name: "lost", kind: "scratch" });
  rmSync(join(server.dir, "workspaces", adaId, id), { recursive: true });
  const files = await exported({});
  expect(files.get("left-out.txt")).toContain(`${folderOf("lost", id)}: The server cannot read this workspace.`);
  expect(files.has(`${folderOf("website")}/.env`)).toBe(true);
  expect((await ada.call("account.exportSizes", {})).workspaces.find((each) => each.id === id)).toMatchObject({ files: 0 });
  await ada.call("workspaces.delete", { id });
});

it("keeps nobody waiting while a long one is read slowly", async () => {
  const space = server.core.services.spaces.get(adaId);
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  for (let i = 0; i < 6; i++) await ada.say(id, "long ".repeat(2000));
  const from = space.conversations.get(id), events = space.conversations.events(id);
  for (let i = 0; i < 200; i++) {
    const copy = space.createConversation({ ...from, title: `Copy ${i}` } as never);
    for (const event of events) space.conversations.append(copy.id, event.kind, event.body);
  }
  const { ticket } = await ada.confirmed("account.export", {});
  let over = false, bytes = 0, read = 0;
  const done = new Promise<void>((resolve, reject) => {
    request(`${ada.origin}/api/download/${ticket}`, { headers: { cookie: ada.cookie } }, (answer) => {
      // Slow at first, so that others ask in the middle of it.
      answer.on("data", (part: Buffer) => { bytes += part.length; if (++read < 40) { answer.pause(); setTimeout(() => answer.resume(), 20); } });
      answer.on("end", () => { over = true; resolve(); });
      answer.on("error", reject);
    }).on("error", reject).end();
  });
  let slowest = 0, asked = 0;
  while (!over) {
    const start = performance.now();
    await bob.call("server.info", {});
    slowest = Math.max(slowest, performance.now() - start);
    asked++;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  await done;
  expect(asked).toBeGreaterThan(10);
  expect(bytes).toBeGreaterThan(100_000);
  expect(slowest).toBeLessThan(200);
}, 60_000);
