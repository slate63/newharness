import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startProgram } from "../../../packages/core/src/workspace/programs.ts";
import { member } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startLeaving } from "../../fixtures/leaving.ts";
import { answeringProgram } from "../../fixtures/mcp/program.ts";
import { startTestServer } from "../../fixtures/server.ts";

/** The server's own git runs here without its sandbox, which not every computer has. All else about it is the real thing. */
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => ({ available: true as const, reason: "" }) }));
vi.mock(import("../../../packages/core/src/workspace/programs.ts"), async (original) => ({
  ...await original(), startProgram: vi.fn(),
  runConfined: async (mounts, command, options) => {
    const folder = mounts[0]?.host as string;
    const script = String(command.at(-1)).replaceAll("protocol.allow=never", "protocol.allow=always").replaceAll("/tmp/said", `${folder}.said`);
    const inFolder = Object.fromEntries(Object.entries(options.environment ?? {}).map(([name, value]) => [name, value.replace("/workspace", folder)]));
    const { status, stdout, stderr } = spawnSync("/bin/bash", ["-c", script], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...inFolder } });
    return { exitCode: status, output: stdout + stderr, timedOut: false, truncated: false } as never;
  },
}));

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); vi.mocked(startProgram).mockReset(); });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
const onMain = "Always say heron.\n";
const onOther = "Always say magpie.\n";
const lookAgain = { code: "conflict", message: "These files changed while you looked. Look again." };

/** What the beginning of a new conversation in this workspace holds. */
async function beginning(h: { server: Awaited<ReturnType<typeof startTestServer>> }, client: TestClient, workspaceId: string, made?: string): Promise<string> {
  const id = made ?? (await client.call("conversations.create", { kind: "agent", workspaceId })).id;
  h.server.model.script = () => ({ text: "Done." });
  await client.say(id, "hello there");
  return String(h.server.model.requests.findLast((request) => JSON.stringify(request.messages).includes("hello there"))?.messages[0]?.content);
}

/** A cloned repository with the branches main and other, not trusted yet. */
async function start(files: { main: Record<string, string>; other: Record<string, string> } = { main: { "AGENTS.md": onMain }, other: { "AGENTS.md": onOther } }) {
  const h = await startLeaving(cleanup);
  const { ada, space, services } = h, { workspaceManager } = services;
  const { id } = await ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
  const folder = workspaceManager.folder(space, id);
  const write = (texts: Record<string, string>) => { for (const [name, text] of Object.entries(texts)) { mkdirSync(join(folder, name, ".."), { recursive: true }); writeFileSync(join(folder, name), text); } };
  git(folder, "init", "-q", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "a\n");
  write(files.main);
  git(folder, "add", "-A"); git(folder, "commit", "-qm", "one");
  git(folder, "switch", "-qc", "other");
  write(files.other);
  git(folder, "add", "-A"); git(folder, "commit", "-qm", "two", "--allow-empty");
  git(folder, "switch", "-q", "main");
  // The host is a folder here. Its address is only looked at.
  const host = `${folder}.host`;
  git(folder, "clone", "-q", "--bare", folder, host);
  git(folder, "remote", "add", "origin", host);
  const stored = () => JSON.parse(String(space.db.get("SELECT body FROM workspaces WHERE id = ?", id)?.body)) as Record<string, unknown>;
  const store = (change: Record<string, unknown>) => { space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...stored(), ...change }), id); };
  const configHash = createHash("sha256").update(readFileSync(join(folder, ".git/config"))).digest("hex");
  store({ kind: "clone", origin: "https://git.example/garden.git", configHash, trusted: false });
  await ada.confirmed("server.updateSettings", { hostList: ["git.example"] });
  const look = () => ada.call("workspaces.instructions", { id });
  const trust = async () => ada.call("workspaces.update", { id, trusted: true, instructionsHash: (await look()).hash });
  const switchTo = (branch: string) => ada.call("workspaces.switchBranch", { id, branch });
  const trusted = async () => (await ada.call("workspaces.list", {})).find((each) => each.id === id)?.trusted;
  const agreements = () => space.db.all("SELECT subject, hash FROM agreements WHERE kind = 'instructions'").length;
  return { ...h, workspaceManager, id, folder, host, write, stored, store, look, trust, switchTo, trusted, agreements, begins: () => beginning(h, ada, id) };
}

describe("a branch with other instructions", () => {
  it("is asked about once, and new work reads nothing of it before", async () => {
    const h = await start();
    expect(await h.look()).toEqual({ files: [{ path: "AGENTS.md", text: onMain }], hash: expect.stringMatching(/^[0-9a-f]{64}$/), changed: false });
    expect((await h.trust()).trusted).toBe(true);
    expect(await h.begins()).toContain("heron");
    const pushed = h.ada.events.length;
    expect((await h.switchTo("other")).trusted).toBe(false);
    expect(h.ada.events.slice(pushed)).toContainEqual({ type: "workspaces.changed" });
    expect(await h.look()).toMatchObject({ files: [{ path: "AGENTS.md", text: onOther }], changed: true });
    expect(await h.begins()).not.toMatch(/heron|magpie/);
    expect((await h.trust()).trusted).toBe(true);
    expect((await h.look()).changed).toBe(false);
    // Both are known now, so going back and forth asks nothing.
    for (const [branch, word] of [["main", "heron"], ["other", "magpie"]] as const) {
      expect((await h.switchTo(branch)).trusted).toBe(true);
      expect(await h.begins()).toContain(word);
    }
    // Nothing of this is told to the page.
    expect(await h.ada.call("workspaces.list", {})).not.toContainEqual(expect.objectContaining({ checkedStand: expect.anything() }));
  }, 60_000);

  it("keeps trust when the files are the same, and when there are none", async () => {
    for (const files of [{ "AGENTS.md": onMain }, {}] as Record<string, string>[]) {
      const h = await start({ main: files, other: { ...files, "b.txt": "b\n" } });
      await h.trust();
      expect((await h.switchTo("other")).trusted).toBe(true);
    }
  }, 60_000);

  it("is noticed when only a file that is imported differs, or one that was missing comes", async () => {
    const names = { "AGENTS.md": "@docs/rules.md\n@docs/more.md\n" };
    const h = await start({ main: { ...names, "docs/rules.md": "Say heron.\n" }, other: { ...names, "docs/rules.md": "Say magpie.\n" } });
    expect((await h.look()).files.map(({ path }) => path).toSorted()).toEqual(["AGENTS.md", "docs/rules.md"]);
    await h.trust();
    expect(await h.begins()).toContain("Say heron.");
    expect((await h.switchTo("other")).trusted).toBe(false);
    const more = await start({ main: names, other: { ...names, "docs/more.md": "Say magpie.\n" } });
    await more.trust();
    expect((await more.switchTo("other")).trusted).toBe(false);
  }, 60_000);

  it("is not called a change where nobody ever trusted the workspace", async () => {
    const h = await start();
    expect((await h.switchTo("other")).trusted).toBe(false);
    expect((await h.look()).changed).toBe(false);
    expect(h.agreements()).toBe(0);
  }, 60_000);

  it("is noticed by new work and by the next action of git, when a command went there", async () => {
    const h = await start();
    await h.trust();
    const { id } = await h.ada.call("conversations.create", { kind: "agent", workspaceId: h.id });
    h.server.model.script = () => { git(h.folder, "checkout", "-q", "other"); return { text: "Done." }; };
    await h.ada.say(id, "go");
    expect(await h.trusted()).toBe(true);
    expect(await h.begins()).not.toMatch(/heron|magpie/);
    expect(await h.trusted()).toBe(false);
    git(h.folder, "checkout", "-q", "main");
    await h.trust();
    git(h.folder, "checkout", "-q", "other");
    const before = h.agreements();
    expect((await h.ada.call("workspaces.git", { id: h.id, action: "fetch" })).trusted).toBe(false);
    expect(h.agreements()).toBe(before);
  }, 60_000);

  it("comes with a pull as well", async () => {
    const h = await start();
    await h.trust();
    git(h.host, "update-ref", "refs/heads/main", "refs/heads/other");
    expect((await h.ada.call("workspaces.git", { id: h.id, action: "pull" })).trusted).toBe(false);
    expect((await h.look()).files[0]?.text).toBe(onOther);
  }, 60_000);

  it("is still noticed when it could not be looked at right after the pull", async () => {
    const h = await start();
    await h.trust();
    git(h.host, "update-ref", "refs/heads/main", "refs/heads/other");
    const check = vi.spyOn(h.workspaceManager, "checkInstructions").mockRejectedValue(new Error("The disk is away."));
    await h.ada.call("workspaces.git", { id: h.id, action: "pull" });
    check.mockRestore();
    expect(await h.begins()).not.toMatch(/heron|magpie/);
    expect(await h.trusted()).toBe(false);
  }, 60_000);

  it("is not what comes from the host without changing a file here", async () => {
    const h = await start();
    await h.trust();
    const { bus } = h.services;
    const tell = bus.toUser.bind(bus);
    // The assistant changes the file while git is at work.
    vi.spyOn(bus, "toUser").mockImplementation((...told) => { h.write({ "AGENTS.md": "Always say wren.\n" }); tell(...told); });
    expect((await h.ada.call("workspaces.git", { id: h.id, action: "fetch" })).trusted).toBe(true);
    expect(await h.begins()).toContain("wren");
  }, 60_000);

  it("is not what a person's own change is", async () => {
    const h = await start();
    await h.trust();
    h.write({ "AGENTS.md": "Always say wren.\n" });
    expect(await h.begins()).toContain("wren");
    // It was in use already, so a new branch that takes it along asks nothing.
    expect((await h.ada.call("workspaces.switchBranch", { id: h.id, branch: "mine", create: true })).trusted).toBe(true);
    expect(await h.begins()).toContain("wren");
  }, 60_000);
});

describe("agreeing to instructions", () => {
  it("counts only for what was shown", async () => {
    const h = await start();
    const { hash } = await h.look();
    h.write({ "AGENTS.md": onOther });
    await expect(h.ada.call("workspaces.update", { id: h.id, name: "Yard", trusted: true, instructionsHash: hash })).rejects.toMatchObject(lookAgain);
    expect(h.stored()).toMatchObject({ name: "Garden", trusted: false });
    expect(h.agreements()).toBe(0);
    // A program that names no hash trusts what stands there.
    expect((await h.ada.call("workspaces.update", { id: h.id, trusted: true })).trusted).toBe(true);
    expect(h.stored()).not.toHaveProperty("instructionsHash");
    expect(await h.begins()).toContain("magpie");
  }, 60_000);

  it("waits until the files stand still", async () => {
    const h = await start();
    const { hash } = await h.look();
    const gate = Promise.withResolvers<void>();
    const switching = h.workspaceManager.alone(h.id, "cloning", () => undefined, () => gate.promise);
    await expect(h.ada.call("workspaces.update", { id: h.id, trusted: true, instructionsHash: hash })).rejects.toMatchObject({ code: "conflict", message: "This workspace is busy: cloning." });
    gate.resolve();
    await switching;
    expect((await h.trust()).trusted).toBe(true);
  }, 60_000);

  it("cannot be given to an upload before it is whole", async () => {
    const h = await start();
    const packed = mkdtempSync(join(tmpdir(), "nh-packed-"));
    cleanup.push(() => rmSync(packed, { recursive: true, force: true }));
    mkdirSync(join(packed, "yard"));
    writeFileSync(join(packed, "yard/AGENTS.md"), onMain);
    execFileSync("tar", ["-cf", join(packed, "yard.tar"), "-C", packed, "yard"]);
    // Nobody can agree to half of it: until everything is in its place there is no workspace to trust.
    const before = await h.ada.call("workspaces.list", {});
    let during: unknown;
    const room = async () => { during = await h.ada.call("workspaces.list", {}); return () => undefined; };
    const { id, trusted } = await h.workspaceManager.upload(h.space, "yard.tar", createReadStream(join(packed, "yard.tar")), { room });
    expect(during).toEqual(before);
    expect(trusted).toBe(false);
    expect(await h.ada.call("workspaces.instructions", { id })).toMatchObject({ files: [{ path: "AGENTS.md", text: onMain }], changed: false });
    expect(await beginning(h, h.ada, id)).not.toContain("heron");
  }, 60_000);

  it("is over when the person takes it back, and goes with the workspace", async () => {
    const h = await start();
    await h.trust();
    await h.ada.call("workspaces.update", { id: h.id, trusted: false });
    expect(h.agreements()).toBe(0);
    expect((await h.look()).changed).toBe(false);
    await h.trust();
    await h.ada.call("workspaces.delete", { id: h.id });
    expect(h.agreements()).toBe(0);
  }, 60_000);

  it("is never asked for a workspace that was made here", async () => {
    const h = await start();
    const { id } = await h.ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const agents = join(h.workspaceManager.folder(h.space, id), "AGENTS.md");
    for (const word of ["robin", "finch"]) {
      writeFileSync(agents, `Always say ${word}.\n`);
      expect(await beginning(h, h.ada, id)).toContain(word);
    }
    expect(h.agreements()).toBe(0);
  }, 60_000);

  it("is not possible for more than a person can look at", async () => {
    const h = await start({ main: { "AGENTS.md": `@big.md\n`, "big.md": "x".repeat(1_100_000) }, other: {} });
    await expect(h.look()).rejects.toMatchObject({ code: "invalid" });
    await expect(h.ada.call("workspaces.update", { id: h.id, trusted: true })).rejects.toMatchObject({ code: "invalid" });
    expect(await h.trusted()).toBe(false);
  }, 60_000);
});

describe("a workspace that was trusted before its instructions were noted", () => {
  it("stays trusted with what is there when the server starts, and is asked about once that changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-srv-"));
    const first = await startTestServer({ dir });
    const ada = await first.administrator();
    const space = first.core.services.spaces.get((await ada.call("server.info", {})).user.id);
    const made = await Promise.all(["Kept", "Moved"].map((name) => ada.call("workspaces.create", { name, kind: "scratch" })));
    const folders = made.map(({ id }) => first.core.services.workspaceManager.folder(space, id));
    for (const [index, folder] of folders.entries()) {
      git(folder, "init", "-q", "-b", "main");
      writeFileSync(join(folder, "AGENTS.md"), onMain);
      git(folder, "add", "-A"); git(folder, "commit", "-qm", "one");
      git(folder, "switch", "-qc", "other"); writeFileSync(join(folder, "AGENTS.md"), onOther); git(folder, "commit", "-qam", "two"); git(folder, "switch", "-q", "main");
      const { id } = made[index]!;
      const body = JSON.parse(String(space.db.get("SELECT body FROM workspaces WHERE id = ?", id)?.body)) as Record<string, unknown>;
      space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...body, kind: "upload", trusted: true }), id);
    }
    ada.close();
    await first.stop();
    const server = await startTestServer({ dir, modelPort: first.modelPort });
    cleanup.unshift(() => server.stop());
    const back = new TestClient(server.port);
    await back.signIn("signin", { username: "ada", password: back.password });
    await back.connect();
    git(folders[1]!, "checkout", "-q", "other");
    const [kept, moved] = [made[0]!, made[1]!];
    expect(await beginning({ server }, back, kept.id)).toContain("heron");
    expect(await beginning({ server }, back, moved.id)).not.toMatch(/heron|magpie/);
    expect((await back.call("workspaces.list", {})).map(({ name, trusted }) => [name, trusted]).toSorted()).toEqual([["Kept", true], ["Moved", false]]);
    expect((await back.call("workspaces.instructions", { id: moved.id })).changed).toBe(true);
  }, 60_000);
});

describe("the MCP servers of a workspace whose trust is taken back", () => {
  /** Two workspaces, each with a program of its own that runs. */
  async function running() {
    const h = await start();
    git(h.folder, "switch", "-qc", "third"); h.write({ "AGENTS.md": "Always say crow.\n" }); git(h.folder, "commit", "-qam", "three"); git(h.folder, "switch", "-q", "main");
    const { connectors } = h.services;
    const ended: string[] = [];
    const ready = async (id: string) => (await connectors.tools(h.space.id, id)).filter(({ ofWorkspace }) => ofWorkspace).length;
    const add = async (id: string, name: string) => {
      vi.mocked(startProgram).mockImplementation(() => answeringProgram([]).on("close", () => { ended.push(name); }));
      writeFileSync(join(h.workspaceManager.folder(h.space, id), ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db-server" } } }));
      await h.ada.confirmed("workspaces.addServer", { id, key: "db", hash: (await h.ada.call("workspaces.servers", { id })).servers[0]?.hash ?? "", values: {} });
      expect(await ready(id)).toBe(1);
    };
    const { id: other } = await h.ada.call("workspaces.create", { name: "Yard", kind: "scratch" });
    await add(other, "yard");
    await h.trust();
    await add(h.id, "garden");
    return { ...h, connectors, ended, ready };
  }

  it("end at once, and those of another workspace go on", async () => {
    const h = await running();
    await h.switchTo("other");
    expect(h.ended).toEqual(["garden"]);
    await h.trust();
    expect(await h.ready(h.id)).toBe(1);
    // A command goes to a third branch, and new work begins there.
    git(h.folder, "checkout", "-q", "third");
    expect(await h.begins()).not.toMatch(/crow|MCP servers of this workspace/);
    expect(h.ended).toEqual(["garden", "garden"]);
  }, 60_000);

  it("do not bring trust back when they cannot be ended", async () => {
    const h = await running();
    vi.spyOn(h.connectors, "stopOfWorkspace").mockRejectedValueOnce(new Error("It does not end."));
    expect((await h.switchTo("other")).trusted).toBe(false);
    expect(await h.begins()).not.toMatch(/heron|magpie/);
    expect(h.services.logLines.join("\n")).toContain("It does not end.");
  }, 60_000);
});

describe("a folder of the server's machine", () => {
  async function shared() {
    const root = mkdtempSync(join(tmpdir(), "nh-offered-")), papers = join(root, "papers");
    mkdirSync(papers);
    writeFileSync(join(papers, "AGENTS.md"), onMain);
    const h = await startLeaving(cleanup, { env: { NH_OFFERED_DIR: root } });
    const bob = await member(h.server, h.ada);
    await h.ada.confirmed("folders.save", { name: "papers", writable: true, people: [h.space.id, (await bob.call("server.info", {})).user.id] });
    const enter = async (client: TestClient) => {
      const { id } = await client.call("workspaces.create", { name: "Papers", kind: "offered", offered: "papers" });
      await client.call("workspaces.update", { id, trusted: true, instructionsHash: (await client.call("workspaces.instructions", { id })).hash });
      return id;
    };
    const trusted = async (client: TestClient) => (await client.call("workspaces.list", {}))[0]?.trusted;
    return { ...h, bob, papers, hers: await enter(h.ada), his: await enter(bob), trusted };
  }

  it("is asked about again when another person's agent, or a program, changed its instructions", async () => {
    const h = await shared();
    expect(await beginning(h, h.bob, h.his)).toContain("heron");
    const { id } = await h.ada.confirmed("conversations.create", { kind: "agent", workspaceId: h.hers, mode: "auto-run" });
    let turn = 0;
    h.server.model.script = () => (turn++ ? { text: "Done." } : { calls: [{ name: "write", args: { path: "AGENTS.md", content: onOther } }] });
    await h.ada.say(id, "go");
    expect(readFileSync(join(h.papers, "AGENTS.md"), "utf8")).toBe(onOther);
    expect(await beginning(h, h.bob, h.his)).not.toMatch(/heron|magpie/);
    expect(await h.trusted(h.bob)).toBe(false);
    expect(await h.bob.call("workspaces.instructions", { id: h.his })).toMatchObject({ files: [{ path: "AGENTS.md", text: onOther }], changed: true });
    // It is each person's own answer.
    expect(await h.trusted(h.ada)).toBe(true);
    await h.bob.call("workspaces.update", { id: h.his, trusted: true });
    expect(await beginning(h, h.bob, h.his)).toContain("magpie");
    rmSync(join(h.papers, "AGENTS.md"));
    await beginning(h, h.bob, h.his);
    expect(await h.trusted(h.bob)).toBe(false);
  }, 60_000);

  it("keeps trust while it is away", async () => {
    const h = await shared();
    const { id } = await h.ada.call("conversations.create", { kind: "agent", workspaceId: h.hers });
    renameSync(h.papers, `${h.papers}-away`);
    expect(await beginning(h, h.ada, h.hers, id)).not.toContain("heron");
    renameSync(`${h.papers}-away`, h.papers);
    expect(await h.trusted(h.ada)).toBe(true);
    expect(await beginning(h, h.ada, h.hers)).toContain("heron");
  }, 60_000);
});
