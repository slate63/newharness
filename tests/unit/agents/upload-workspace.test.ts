import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { packZip } from "../../../apps/web/src/skills/zip.ts";
import { UserError } from "../../../packages/core/src/errors.ts";
import type { UploadedWorkspace } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import { linkMode, pax, tar, tarHeader, zip } from "../../fixtures/archives.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** The same on every machine: without the command sandbox, as on many home servers. One part switches it on, and runs the programs without it. */
const sandbox = vi.hoisted(() => ({ available: false, reason: "The sandbox is off in this test." }));
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => sandbox as never }));
vi.mock(import("../../../packages/core/src/workspace/programs.ts"), async (original) => ({
  ...await original(),
  runConfined: async (mounts, command) => {
    if (!sandbox.available) throw new Error("Something was run without the sandbox.");
    const script = mounts.reduce((text, { inside, host }) => text.replaceAll(inside, host), String(command.at(-1)));
    const { status, stdout, stderr } = spawnSync("/bin/bash", ["-c", script], { encoding: "utf8" });
    return { exitCode: status, output: stdout + stderr, timedOut: false, truncated: false } as never;
  },
}));

let server: TestServer;
let ada: TestClient;
const limit = 5_000_000;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { limits } = await ada.call("server.settings", {});
  await ada.confirmed("server.updateSettings", { limits: { ...limits, workspaceBytes: limit } });
}, 60_000);
afterAll(() => server.stop());
beforeEach(async () => { for (const { id } of await ada.call("workspaces.list", {})) await ada.call("workspaces.delete", { id }); });
afterEach(() => { sandbox.available = false; vi.restoreAllMocks(); });

const space = (name = "ada") => server.core.services.spaces.get(server.core.services.accounts.users().find((user) => user.username === name)?.id as string);
const folders = () => { const place = join(server.dir, "workspaces", space().id); return existsSync(place) ? readdirSync(place) : []; };
const unfinished = () => readdirSync(join(space().folder, "tmp")).filter((name) => name.startsWith("upload-"));
const upload = async (name: string, bytes: Buffer, client = ada, headers = {}) => {
  const { status, body } = await client.http("POST", `/api/workspace?name=${encodeURIComponent(name)}`, bytes, headers);
  return { status, body: JSON.parse(body) as UploadedWorkspace & { problem: string } };
};
const file = (id: string, path: string) => readFileSync(join(server.core.services.workspaceManager.folder(space(), id), path), "utf8");
/** It is refused with these words, and no workspace, folder or file is left of it. */
async function refused(name: string, bytes: Buffer, problem: string) {
  expect(await upload(name, bytes)).toEqual({ status: 400, body: { problem } });
  expect(await ada.call("workspaces.list", {})).toEqual([]);
  expect([folders(), unfinished()]).toEqual([[], []]);
}
const project = [{ name: "garden/a.txt", content: "tulip" }, { name: "garden/src/run.sh", content: "#!/bin/sh\n", mode: 0o755 }, { name: "garden/.git/config", content: "[core]\n" }, { name: "garden/AGENTS.md", content: "Say heron.\n" }];

describe("an uploaded project on a server without the command sandbox", () => {
  it.each([["garden.tar", tar(...project)], ["garden.tar.gz", gzipSync(tar(...project))], ["Garden.TGZ", gzipSync(tar(...project))], ["garden.zip", zip(...project)]])("%s becomes a workspace", async (name, bytes) => {
    const { status, body } = await upload(name, bytes);
    expect({ status, body }).toMatchObject({ status: 200, body: { name: name.split(".")[0], kind: "upload", origin: name, trusted: false, bytes: 33, busy: "", problem: "", leftOut: 0, instructionFiles: ["AGENTS.md"] } });
    expect([file(body.id, "a.txt"), file(body.id, "src/run.sh")]).toEqual(["tulip", "#!/bin/sh\n"]);
    const { leftOut: _leftOut, ...workspace } = body;
    expect(await ada.call("workspaces.list", {})).toEqual([workspace]);
    expect([folders(), unfinished()]).toEqual([[body.id], []]);
    expect((await ada.call("workspaces.files", { id: body.id, path: "" })).map((entry) => entry.name)).toContain("a.txt");
  });
  it("can be a folder that the page packed", async () => {
    const text = (content: string) => new TextEncoder().encode(content);
    const { body } = await upload("yard.zip", Buffer.from(packZip([{ path: "yard/é.txt", bytes: text("one") }, { path: "yard/in/b.txt", bytes: text("two") }])));
    expect([body.name, file(body.id, "é.txt"), file(body.id, "in/b.txt")]).toEqual(["yard", "one", "two"]);
  });
  it("waits for its turn when the same person sends several at once, also after one that is refused", async () => {
    /** Folders that are being filled. There are never two for one person. */
    let most = 0;
    const look = setInterval(() => { most = Math.max(most, folders().filter((name) => name.endsWith(".new")).length); }, 1);
    try {
      const large = tar({ name: "a.bin", content: "x".repeat(900_000) }, { name: "b.txt", content: "b" });
      const answers = await Promise.all([upload("a.tar", large), upload("b.tar", Buffer.from("no archive")), upload("c.tar", large), upload("d.tar", large)]);
      expect(answers.map(({ status }) => status)).toEqual([200, 400, 200, 200]);
    } finally { clearInterval(look); }
    expect(most).toBe(1);
    expect([folders().length, unfinished()]).toEqual([3, []]);
  });
  it("says how much was left out", async () => {
    const { body } = await upload("a.tar", tar({ name: "k", content: "k" }, { name: "p", type: "6" }, { name: "d", type: "3" }, { name: "l", type: "2", link: "/etc/passwd" }, { name: "h", type: "1", link: "/etc/passwd" }));
    expect(body.leftOut).toBe(4);
    expect(folders()).toEqual([body.id]);
    expect(readdirSync(join(server.dir, "workspaces", space().id, body.id))).toEqual(["k"]);
  });
  it("can be sent with a key of the interface for programs", async () => {
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const { status, body } = await upload("a.zip", zip({ name: "a", content: "a" }), ada, { authorization: `Bearer ${key}` });
    expect([status, body.leftOut]).toEqual([200, 0]);
  });
  it("belongs to whoever sent it", async () => {
    const bob = await member(server, ada, "bob");
    const { body } = await upload("a.zip", zip({ name: "a", content: "a" }));
    expect(await bob.call("workspaces.list", {})).toEqual([]);
    await expect(bob.call("workspaces.files", { id: body.id, path: "" })).rejects.toMatchObject({ code: "not-found" });
  });
});

describe("an upload that is refused", () => {
  const outside = (name: string) => `This archive holds a file that would land outside the workspace (${name}), so nothing was unpacked.`;
  const larger = "Unpacked, that is larger than a workspace may be (0.0 GB).";
  it.each<[string, string, Buffer, string]>([
    ["steps out", "a.tar", tar({ name: "k" }, { name: "../../x", content: "x" }), outside("../../x")],
    ["names a place on the disk", "a.zip", zip({ name: "k" }, { name: "/etc/cron.d/x", content: "x" }), outside("/etc/cron.d/x")],
    ["is a bomb", "a.tar.gz", gzipSync(tar({ name: "a", content: Buffer.alloc(limit + 1) })), larger],
    ["is a bomb that says it is small", "a.zip", zip({ name: "a", content: Buffer.alloc(limit * 10), claims: 10 }), "The archive could not be unpacked: it is damaged or not complete."],
    ["says too much", "a.tar", tarHeader({ name: "a", type: "L", size: 2_000_000 }), "This archive says more than 1 MB about one of its files, so nothing was unpacked."],
    ["has a password", "a.zip", zip({ name: "a", content: "a", flags: 1 }), "This .zip has a password. Unpack it and upload it without one."],
    ["is cut off", "a.tar.gz", gzipSync(tar({ name: "a", content: "a" })).subarray(0, 40), "The archive could not be unpacked: it is damaged or not complete."],
    ["is no archive", "a.rar", Buffer.from("x"), "Upload a .zip, .tar or .tar.gz file."],
  ])("because it %s leaves nothing", (_why, name, bytes, problem) => refused(name, bytes, problem));
  it("because only the sandbox could open it says so", async () => {
    await refused("a.tar.xz", Buffer.alloc(100), "This server cannot open .tar.xz files. Upload a .zip or .tar.gz file.");
    await refused("a.TAR.BZ2", Buffer.alloc(100), "This server cannot open .tar.bz2 files. Upload a .zip or .tar.gz file.");
  });
  it("because it is larger than a workspace is refused at once", () => refused("a.zip", Buffer.alloc(limit + 1), "That is larger than a workspace may be (0.0 GB)."));
  it("because the person's room is used up gives that reason, and gives the room back", async () => {
    const { disk } = server.core.services;
    const real = disk.ensureRoom.bind(disk);
    let [held, asked] = [0, 0];
    vi.spyOn(disk, "ensureRoom").mockImplementation(async (userId, bytes = 0, fresh) => {
      // The first question is about the archive itself.
      if (++asked === 2) throw new UserError("refused", "Your data takes too much.");
      const free = await real(userId, bytes, fresh);
      held += bytes;
      return () => { held -= bytes; free(); };
    });
    await refused("a.tar", tar({ name: "a", content: "a" }), "Your data takes too much.");
    asked = 2;
    expect((await upload("a.tar", tar({ name: "a", content: "a" }))).status).toBe(200);
    expect(asked).toBe(4);
    await expect.poll(() => held).toBe(0);
  });
  it("does not make links that lead out by a detour", async () => {
    const { body } = await upload("a.zip", zip({ name: "d/e/f" }, { name: "k" }, { name: "d/e/up", content: "../..", mode: linkMode }, { name: "out", content: "d/e/up/../../../secret", mode: linkMode }));
    expect(body.leftOut).toBe(1);
    expect(lstatSync(join(server.dir, "workspaces", space().id, body.id, "out"), { throwIfNoEntry: false })).toBeUndefined();
  });
  it("keeps a name from a longer record in bounds too", () => refused("a.tar", tar({ name: "k" }, pax({ path: "../x" }), { name: "fine", content: "x" }), outside("../x")));
});

describe("an upload that ends in the middle", () => {
  /** Holds the unpacking at its first question for room, and says what is there meanwhile. */
  function gate() {
    const { disk } = server.core.services;
    const real = disk.ensureRoom.bind(disk);
    const [reached, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let asked = 0;
    vi.spyOn(disk, "ensureRoom").mockImplementation(async (...given) => { if (++asked === 2) { reached.resolve(); await open.promise; } return real(...given); });
    return { reached: reached.promise, open: () => open.resolve() };
  }
  it("is no workspace before it is whole, so nobody can trust half of it", async () => {
    const { reached, open } = gate();
    const sent = upload("a.tar", tar(...project));
    await reached;
    expect(await ada.call("workspaces.list", {})).toEqual([]);
    expect(folders()).toEqual([expect.stringMatching(/^\w+\.new$/)]);
    open();
    expect((await sent).body).toMatchObject({ trusted: false, leftOut: 0 });
  });
  it("because whoever sent it went away leaves nothing", async () => {
    const sending = request({ host: "127.0.0.1", port: server.port, method: "POST", path: "/api/workspace?name=a.tar", headers: { host: ada.host, origin: ada.origin, "x-nh-request": "1", cookie: ada.cookie, "content-length": 4_000_000 } });
    sending.on("error", () => {});
    sending.write(Buffer.alloc(1_000_000));
    await expect.poll(unfinished).toHaveLength(1);
    sending.destroy();
    await expect.poll(unfinished).toEqual([]);
    expect(folders()).toEqual([]);
    expect(server.log.filter((line) => /api\/workspace/.test(line))).toEqual([]);
  });
  it("because the server closes leaves nothing", async () => {
    const { reached, open } = gate();
    const sent = upload("a.tar", tar(...project));
    await reached;
    await server.core.services.workspaceManager.stopUploads();
    expect(await sent).toEqual({ status: 400, body: { problem: "This was stopped, so nothing was unpacked." } });
    open();
    expect([folders(), unfinished(), await ada.call("workspaces.list", {})]).toEqual([[], [], []]);
  });
  it("because the person's account is removed leaves nothing, and stops nobody else", async () => {
    const eve = await member(server, ada, "eve");
    const hers = space("eve").id;
    const { reached, open } = gate();
    const sent = upload("a.tar", tar(...project), eve).catch(() => undefined);
    await reached;
    await server.core.services.workspaceManager.stopUploads(space().id);
    expect(readdirSync(join(server.dir, "workspaces", hers))).toHaveLength(1);
    await ada.confirmed("users.delete", { id: hers, username: "eve" });
    open();
    await sent;
    expect(existsSync(join(server.dir, "workspaces", hers))).toBe(false);
  });
});

describe("with the command sandbox", () => {
  const bz2 = (bytes: Buffer) => spawnSync("python3", ["-I", "-c", "import bz2, sys; sys.stdout.buffer.write(bz2.compress(sys.stdin.buffer.read()))"], { input: bytes }).stdout;
  it("a .tar.bz2 is opened too, within the same limits", async () => {
    sandbox.available = true;
    const { body } = await upload("garden.tar.bz2", bz2(tar(...project)));
    expect(body).toMatchObject({ name: "garden", bytes: 33, leftOut: 0 });
    await ada.call("workspaces.delete", { id: body.id });
    await refused("a.tar.bz2", bz2(tar({ name: "../x", content: "x" })), "This archive holds a file that would land outside the workspace (../x), so nothing was unpacked.");
    await refused("a.tar.bz2", bz2(tar({ name: "a", content: Buffer.alloc(limit + 100_000) })), "Unpacked, that is larger than a workspace may be (0.0 GB).");
    await refused("a.tar.bz2", bz2(tar(...project)).subarray(0, 60), "The archive could not be unpacked: it is damaged or not complete.");
  });
});

it("removes what a stop of the server left of uploads when it starts, and nothing else", async () => {
  const first = await startTestServer();
  const client = await first.administrator();
  const { id } = await client.call("workspaces.create", { name: "w", kind: "scratch" });
  const { id: person, folder } = first.core.services.spaces.get(first.core.services.accounts.users()[0]?.id as string);
  await first.stop();
  const place = join(first.dir, "workspaces", person);
  for (const name of ["x.new", "x.inner"]) { mkdirSync(join(place, name, "in"), { recursive: true }); writeFileSync(join(place, name, "in/a"), "a"); }
  writeFileSync(join(place, id, "mine.new"), "mine");
  mkdirSync(join(folder, "tmp/upload-x"), { recursive: true });
  const again = await startTestServer({ dir: first.dir });
  try {
    await expect.poll(() => [readdirSync(place), readdirSync(join(folder, "tmp")).filter((name) => name.startsWith("upload-"))]).toEqual([[id], []]);
    expect(readdirSync(join(place, id))).toEqual(["mine.new"]);
  } finally { await again.stop(); }
}, 60_000);
