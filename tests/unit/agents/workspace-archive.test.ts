import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { archivesOf } from "../../../packages/core/src/archive/places.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** The same on every machine: without the command sandbox. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: false, reason: "The sandbox is off in this test." }) }));

let server: TestServer, ada: TestClient, bob: TestClient, id: string, folder: string, base: string;
const put = (path: string, content: string | Buffer = path) => { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), content); };
beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "nh-workspace-archive-"));
  server = await startTestServer();
  ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
}, 60_000);
afterAll(async () => { ada.close(); bob.close(); await server.stop(); rmSync(base, { recursive: true, force: true }); });
beforeEach(async () => {
  ({ id } = await ada.call("workspaces.create", { name: "My/site: 1", kind: "scratch" }));
  folder = join(server.dir, "workspaces", (await ada.call("server.info", {})).user.id, id);
  put(".git/config", Buffer.alloc(100, "g"));
  put("node_modules/a/b.js", Buffer.alloc(200, "b"));
  put("src/x.ts", Buffer.alloc(50, "x"));
});

const get = (ticket: string, client = ada) => fetch(`${client.origin}/api/download/${ticket}`, { headers: { cookie: client.cookie } });
/** Fetches an archive and names the files in it. */
async function archive(ticket: string): Promise<{ zip: string; name: string; files: string[] }> {
  const answer = await get(ticket);
  expect(answer.status).toBe(200);
  const zip = join(base, `${ticket}.zip`);
  writeFileSync(zip, Buffer.from(await answer.arrayBuffer()));
  const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n");
  return { zip, name: decodeURIComponent(/filename\*=UTF-8''(\S+)/.exec(answer.headers.get("content-disposition") ?? "")?.[1] ?? ""), files: names.filter((name) => name && !name.endsWith("/")).toSorted() };
}
const read = (zip: string, name: string) => execFileSync("unzip", ["-p", zip, name], { encoding: "utf8" });

it("says before packing what a download would take, also without the command sandbox", async () => {
  expect(await ada.call("workspaces.sizes", { id })).toEqual({ bytes: 350, files: 3, gitBytes: 100, packageBytes: 200, whole: true, busy: false });
  expect(await ada.call("workspaces.sizes", { id, path: "/workspace/src" })).toMatchObject({ bytes: 50, files: 1, gitBytes: 0, packageBytes: 0 });
  // Counting again within a minute costs nothing.
  put("src/y.ts");
  expect(await ada.call("workspaces.sizes", { id })).toMatchObject({ files: 3 });
});

it("packs everything, hidden files too, or all but history and packages", async () => {
  const whole = await archive((await ada.call("workspaces.download", { id })).ticket);
  expect(whole.files).toEqual([".git/config", "node_modules/a/b.js", "src/x.ts"]);
  expect(whole.name).toBe("Mysite 1.zip");
  expect((await archive((await ada.call("workspaces.download", { id, leaveOut: ["packages", "git"] })).ticket)).files).toEqual(["src/x.ts"]);
  expect((await archive((await ada.call("workspaces.download", { id, leaveOut: ["git"] })).ticket)).files).toEqual(["node_modules/a/b.js", "src/x.ts"]);
});

it("packs one folder, whose own name does not leave it out", async () => {
  const src = await archive((await ada.call("workspaces.download", { id, path: "/workspace/src" })).ticket);
  expect([src.name, src.files]).toEqual(["src.zip", ["x.ts"]]);
  expect((await archive((await ada.call("workspaces.download", { id, path: "node_modules", leaveOut: ["packages"] })).ticket)).files).toEqual(["a/b.js"]);
});

it("keeps a script a script", async () => {
  put("run.sh", "#!/bin/sh\n");
  chmodSync(join(folder, "run.sh"), 0o4755);
  chmodSync(join(folder, "src/x.ts"), 0o600);
  const { zip } = await archive((await ada.call("workspaces.download", { id })).ticket);
  const out = mkdtempSync(join(base, "out-"));
  execFileSync("unzip", ["-q", zip, "-d", out]);
  expect(statSync(join(out, "run.sh")).mode & 0o7777).toBe(0o755);
  expect(statSync(join(out, "src/x.ts")).mode & 0o777).toBe(0o600);
});

it("sends a single file with its length, and as it is when it is fetched", async () => {
  const { ticket } = await ada.call("workspaces.download", { id, path: "/workspace/src/x.ts" });
  put("src/x.ts", "changed since");
  const answer = await get(ticket);
  expect(answer.headers.get("content-length")).toBe("13");
  expect(answer.headers.get("content-disposition")).toContain('filename="x.ts"');
  expect(await answer.text()).toBe("changed since");
  const gone = await ada.call("workspaces.download", { id, path: "src/x.ts" });
  rmSync(join(folder, "src/x.ts"));
  const refused = await get(gone.ticket);
  expect([refused.status, await refused.json()]).toEqual([400, { problem: "This file is no longer there." }]);
});

it("gives nothing that lies outside the workspace, by a link or by a path", async () => {
  const outside = join(base, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "zanzibar");
  symlinkSync(outside, join(folder, "away"));
  symlinkSync(join(outside, "secret.txt"), join(folder, "secret.txt"));
  symlinkSync("x.ts", join(folder, "src/near"));
  const { zip, files } = await archive((await ada.call("workspaces.download", { id })).ticket);
  expect(files).toEqual([".git/config", "left-out.txt", "node_modules/a/b.js", "src/near", "src/x.ts"]);
  expect(read(zip, "left-out.txt").trim().split("\n").toSorted()).toEqual(["away: It is a link that may lead out of this folder.", "secret.txt: It is a link that may lead out of this folder."]);
  expect(await ada.call("workspaces.sizes", { id })).toMatchObject({ bytes: 350 });
  for (const path of ["away", "away/secret.txt", "secret.txt", "../", "..", "src/../..", "/etc", "/etc/passwd", "src/near", "a\0b", "no"]) {
    for (const method of ["workspaces.download", "workspaces.sizes"] as const) await expect(ada.call(method, { id, path }), `${method} ${path}`).rejects.toMatchObject({ code: "not-found" });
  }
});

it("is only for the person whose workspace it is", async () => {
  await ada.call("workspaces.sizes", { id });
  for (const path of [undefined, "src", "src/x.ts"]) {
    for (const method of ["workspaces.download", "workspaces.sizes"] as const) await expect(bob.call(method, { id, ...(path && { path }) })).rejects.toMatchObject({ code: "not-found" });
  }
  const { ticket } = await ada.call("workspaces.download", { id });
  expect((await get(ticket, bob)).status).toBe(404);
  expect((await get(ticket)).status).toBe(200);
});

it("packs one download at a time for a person, and says so before there is a link", async () => {
  const first = await ada.call("workspaces.download", { id });
  await expect(ada.call("workspaces.download", { id })).rejects.toThrow("Another download is being packed for you. Wait until it is done, or cancel it in your browser.");
  // A single file is not packed.
  await ada.call("workspaces.download", { id, path: "src/x.ts" });
  await archive(first.ticket);
  await vi.waitFor(async () => archive((await ada.call("workspaces.download", { id })).ticket));
  // One whose workspace was deleted meanwhile gives its place back too.
  const late = await ada.call("workspaces.download", { id });
  await ada.call("workspaces.delete", { id });
  expect((await get(late.ticket)).status).toBe(400);
  expect(() => archivesOf(server.core.services).places.take("somebody").free()).not.toThrow();
  const other = await ada.call("workspaces.create", { name: "b", kind: "scratch" });
  folder = join(dirname(folder), other.id);
  put("c");
  await vi.waitFor(async () => archive((await ada.call("workspaces.download", { id: other.id })).ticket));
});

it("refuses more than 300,000 files, unless enough of them are left out", async () => {
  await ada.call("workspaces.sizes", { id });
  const counted = [...archivesOf(server.core.services).sizes].find(([key]) => key.includes(id))?.[1];
  Object.assign(await counted?.sizes as object, { files: 300_001 });
  await expect(ada.call("workspaces.download", { id })).rejects.toThrow("This has more than 300,000 files. Leave out the installed packages, or download folder by folder.");
  expect((await archive((await ada.call("workspaces.download", { id, leaveOut: ["packages"] })).ticket)).files).toEqual([".git/config", "src/x.ts"]);
});

it("says when an agent is working there", async () => {
  server.model.script = () => ({ text: "Done.", delayMs: 60_000 });
  const { id: conversation } = await ada.call("conversations.create", { kind: "agent", workspaceId: id });
  await ada.call("conversations.send", { id: conversation, text: "work" });
  expect(await ada.call("workspaces.sizes", { id })).toMatchObject({ files: 3, busy: true });
  await ada.call("conversations.stop", { id: conversation });
  await ada.settled(conversation);
  expect(await ada.call("workspaces.sizes", { id })).toMatchObject({ busy: false });
});
