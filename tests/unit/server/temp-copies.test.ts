import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { joinText, textIn } from "../../../packages/core/src/workspace/join.ts";
import { workFiles } from "../../../packages/core/src/workfiles/workfiles.ts";
import { copyWork } from "../../../packages/core/src/workspace/copy-work.ts";
import { GitFiles } from "../../../packages/engine/src/git-files.ts";
import { GitObjects } from "../../../packages/engine/src/git-objects.ts";
import { Repository } from "../../../packages/engine/src/git.ts";
import { AskError, type Asks } from "../../../packages/engine/src/wire.ts";
import { startLeaving, stepsOf } from "../../fixtures/leaving.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const work of cleanup.splice(0)) await work(); });
const names = { ours: "this copy", theirs: "shop" };

describe("joining", () => {
  it("joins what lies apart and marks what does not", () => {
    expect(joinText("a\nb\nc\nd\n", "A\nb\nc\nd\n", "a\nb\nc\nD\n", names)).toEqual({ text: "A\nb\nc\nD\n", conflicts: 0 });
    expect(joinText("a\n", "b\n", "c", names)).toEqual({ text: "<<<<<<< this copy\nb\n=======\nc\n>>>>>>> shop\n", conflicts: 1 });
    expect(joinText("a\r\n", "b\r\n", "c\r\n", names).text).toBe("<<<<<<< this copy\r\nb\r\n=======\r\nc\r\n>>>>>>> shop\r\n");
    expect(joinText("a\n", "b\n", "b\n", names)).toEqual({ text: "b\n", conflicts: 0 });
    expect(joinText("", "x\n", "y\n", { ours: "this copy", theirs: "s\nh" }).text).toContain(">>>>>>> s h\n");
    expect(textIn(Buffer.from([0, 1]))).toBeUndefined();
    expect(textIn(Buffer.from([0xff, 0xfe]))).toBeUndefined();
  });
  it("is quick with many equal lines", () => {
    const at = Date.now();
    const many = "\n".repeat(200_000);
    expect(joinText(many, `x\n${many}`, `${many}y\n`, names).conflicts).toBe(0);
    expect(Date.now() - at).toBeLessThan(5000);
  });
});

async function shop() {
  const all = await startLeaving(cleanup);
  const { ada, space, server } = all;
  const { services } = server.core;
  const { id } = await ada.call("workspaces.create", { name: "shop", kind: "scratch" });
  const at = (workspace: string, path: string) => join(services.workspaceManager.folder(space, workspace), path);
  const write = (workspace: string, path: string, text: string | Buffer) => { mkdirSync(join(at(workspace, path), ".."), { recursive: true }); writeFileSync(at(workspace, path), text); };
  const read = (workspace: string, path: string) => (existsSync(at(workspace, path)) ? readFileSync(at(workspace, path), "utf8") : null);
  return { ...all, services, id, at, write, read, copy: async () => (await ada.call("workspaces.copy", { id })).id };
}
const lines = (...changed: [number, string][]) => { const all = Array.from({ length: 12 }, (_, at) => `line ${at}`); for (const [at, text] of changed) all[at] = text; return `${all.join("\n")}\n`; };

describe("bringing back", () => {
  it("joins, asks about conflicts, leaves protected files and can be undone", async () => {
    const { ada, services, space, id, at, write, read, copy } = await shop();
    write(id, "both.txt", lines()); write(id, "clash.txt", "a\n"); write(id, "gone.txt", "gone\n"); write(id, "gone2.txt", "gone\n"); write(id, "dir/deep/old.txt", "old\n");
    write(id, ".mcp.json", "{}"); write(id, ".gitignore", "ignored\n*.log\n"); write(id, "pic.bin", Buffer.from([0, 1])); write(id, "run.sh", "echo\n"); write(id, "was-file", "f\n");
    symlinkSync("both.txt", at(id, "link"));
    const mine = await copy();
    write(mine, "both.txt", lines([1, "copy"])); write(id, "both.txt", lines([10, "shop"]));
    write(mine, "clash.txt", "copy\n"); write(id, "clash.txt", "shop\n");
    rmSync(at(mine, "gone.txt")); rmSync(at(mine, "gone2.txt")); write(id, "gone2.txt", "changed\n");
    rmSync(at(mine, "dir"), { recursive: true });
    write(mine, ".mcp.json", '{"mcpServers":{}}'); write(mine, ".agents/hooks.json", "{}"); write(mine, "ignored/x", "x"); write(mine, "a.log", "x");
    write(mine, "pic.bin", Buffer.from([0, 2])); write(id, "pic.bin", Buffer.from([0, 3]));
    chmodSync(at(mine, "run.sh"), 0o755); write(mine, "new/one.txt", "new\n");
    rmSync(at(mine, "link")); symlinkSync("clash.txt", at(mine, "link"));
    rmSync(at(mine, "was-file")); write(mine, "was-file/inside", "i\n");

    const seen = await ada.call("workspaces.compare", { id: mine });
    const states = Object.fromEntries(seen.files.map(({ path, state, both }) => [path, both ? `${state}+` : state]));
    expect(states).toEqual({
      "both.txt": "joined+", "clash.txt": "conflict+", "gone.txt": "only-here", "gone2.txt": "conflict", "dir/deep/old.txt": "only-here", "pic.bin": "conflict", "run.sh": "only-here", "new/one.txt": "only-here", link: "only-here", "was-file": "only-here", "was-file/inside": "only-here",
    });
    expect(seen.protected.sort()).toEqual([".agents/hooks.json", ".mcp.json"]);
    expect(seen.left).toEqual(["a.log", "ignored/"]);
    const { stamp } = seen;
    const all = { "clash.txt": "both", "gone2.txt": "original", "pic.bin": "copy" } as const;
    await expect(ada.call("workspaces.bringBack", { id: mine, stamp, way: "files", choices: {} })).rejects.toThrow("Choose which version of clash.txt to keep.");
    await expect(ada.call("workspaces.bringBack", { id: mine, stamp, way: "files", choices: { ...all, "pic.bin": "both" } })).rejects.toThrow("cannot hold both");
    write(id, "other.txt", "x");
    await expect(ada.call("workspaces.bringBack", { id: mine, stamp, way: "files", choices: all })).rejects.toThrow("Something changed since you looked. Look again.");
    expect(read(id, "clash.txt")).toBe("shop\n");
    const again = await ada.call("workspaces.compare", { id: mine });
    expect(await ada.call("workspaces.bringBack", { id: mine, stamp: again.stamp, way: "files", choices: all })).toEqual({ files: 10, branch: null });
    expect(read(id, "both.txt")).toBe(lines([1, "copy"], [10, "shop"]));
    expect(read(id, "clash.txt")).toBe("<<<<<<< this copy\ncopy\n=======\nshop\n>>>>>>> shop\n");
    expect([read(id, "gone.txt"), read(id, "gone2.txt"), existsSync(at(id, "dir")), read(id, "new/one.txt"), read(id, "was-file/inside")]).toEqual([null, "changed\n", false, "new\n", "i\n"]);
    expect(readFileSync(at(id, "pic.bin"))).toEqual(Buffer.from([0, 2]));
    expect(statSync(at(id, "run.sh")).mode & 0o111).not.toBe(0);
    expect(readlinkSync(at(id, "link"))).toBe("clash.txt");
    expect([read(id, ".mcp.json"), existsSync(at(id, ".agents")), existsSync(at(id, "ignored"))]).toEqual(["{}", false, false]);
    // The second time there is nothing to bring.
    const third = await ada.call("workspaces.compare", { id: mine });
    expect(third.files.map(({ path }) => path)).toEqual([]);
    expect(await ada.call("workspaces.bringBack", { id: mine, stamp: third.stamp, way: "files", choices: {} })).toEqual({ files: 0, branch: null });
    // All of it goes back as one action, and the link before it.
    const act = String(space.db.get("SELECT act FROM kept_files WHERE workspace_id = ? AND path = 'both.txt'", id)?.act);
    await workFiles(services).undo(space, id, act);
    expect(readdirSync(join(at(id, "x"), "..")).sort()).toEqual([".gitignore", ".mcp.json", "both.txt", "clash.txt", "dir", "gone.txt", "gone2.txt", "new", "other.txt", "pic.bin", "run.sh", "was-file"]);
    expect([read(id, "both.txt"), read(id, "clash.txt"), read(id, "gone.txt"), read(id, "dir/deep/old.txt"), read(id, "new/one.txt"), read(id, "was-file")]).toEqual([lines([10, "shop"]), "shop\n", "gone\n", "old\n", null, "f\n"]);
    expect(lstatSync(at(id, "link"), { throwIfNoEntry: false })).toBeUndefined();
  }, 60_000);

  it("brings a copy up to date and tells its agent", async () => {
    const { ada, space, server, id, at, write, read } = await shop();
    write(id, "a.txt", "a\n"); write(id, "b.txt", lines()); write(id, "c.txt", "c\n"); write(id, ".mcp.json", "{}"); write(id, "d.txt", "d\n");
    const conversation = (await ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId: id })).id;
    const mine = (await ada.call("workspaces.copy", { id })).id;
    const inside = (await ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId: mine })).id;
    server.model.script = () => ({ text: "Fine." });
    await ada.call("conversations.send", { id: inside, text: "Hello" });
    await ada.settled(inside);
    write(id, "a.txt", "newer\n"); write(id, "b.txt", lines([1, "shop"])); write(id, "c.txt", "shop\n"); write(id, ".mcp.json", '{"a":1}'); rmSync(at(id, "d.txt")); write(id, "e/f.txt", "f\n");
    write(mine, "b.txt", lines([10, "copy"])); write(mine, "c.txt", "copy\n");
    const { stamp } = await ada.call("workspaces.compare", { id: mine });
    expect(await ada.call("workspaces.refresh", { id: mine, stamp })).toEqual({ files: 6, conflicts: ["c.txt"] });
    expect([read(mine, "a.txt"), read(mine, "b.txt"), read(mine, "d.txt"), read(mine, "e/f.txt"), read(mine, ".mcp.json")]).toEqual(["newer\n", lines([1, "shop"], [10, "copy"]), null, "f\n", '{"a":1}']);
    expect(read(mine, "c.txt")).toContain("<<<<<<< this copy\ncopy\n=======\nshop\n>>>>>>> shop\n");
    const notices = space.conversations.path(inside).flatMap((event) => (event.kind === "notice" ? [event.body.text] : []));
    expect(notices.at(-1)).toContain('"c.txt"');
    expect(space.conversations.path(conversation)).toEqual([]);
    const seen = await ada.call("workspaces.compare", { id: mine });
    expect(seen.files.map(({ path, state }) => [path, state])).toEqual([["b.txt", "only-here"], ["c.txt", "only-here"]]);
    // The list counts them after a moment.
    for (const until = Date.now() + 40_000; ;) {
      const changed = (await ada.call("workspaces.list", {})).find((each) => each.id === mine)?.copy?.changed;
      if (changed === 2) break;
      if (Date.now() > until) throw new Error(`It counts ${changed}.`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }, 90_000);

  it("refuses what is no copy, and too many files", async () => {
    const { ada, id, write, copy } = await shop();
    await expect(ada.call("workspaces.compare", { id })).rejects.toThrow("not a copy");
    const mine = await copy();
    for (let at = 0; at < 2001; at++) write(mine, `many/${at}.txt`, `${at}\n`);
    const seen = await ada.call("workspaces.compare", { id: mine });
    expect([seen.more, seen.files.length]).toEqual([true, 2000]);
    await expect(ada.call("workspaces.bringBack", { id: mine, stamp: seen.stamp, way: "files", choices: {} })).rejects.toThrow("Take them over as a branch.");
  }, 90_000);
});

const run = (folder: string, ...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@b", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@b", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
const until = async (what: string, is: () => Promise<boolean> | boolean) => { for (const end = Date.now() + 45_000; !(await is()); await new Promise((resolve) => setTimeout(resolve, 100))) if (Date.now() > end) throw new Error(`Not in time: ${what}`); };

describe("a branch taken by the built-in git", () => {
  it("copies commits and files, and refuses a name that exists", async () => {
    const top = mkdtempSync(join(tmpdir(), "take-"));
    cleanup.push(() => rmSync(top, { recursive: true, force: true }));
    const [a, b] = [join(top, "a"), join(top, "b")];
    mkdirSync(a); run(a, "init", "-q", "-b", "main"); writeFileSync(join(a, "one"), "1\n"); run(a, "add", "."); run(a, "commit", "-qm", "one");
    cpSync(a, b, { recursive: true });
    run(b, "switch", "-qc", "work/x"); mkdirSync(join(b, "d")); writeFileSync(join(b, "d/two"), "2\n"); run(b, "add", "."); run(b, "commit", "-qm", "two"); writeFileSync(join(b, "one"), "3\n"); run(b, "commit", "-qam", "three"); run(b, "gc", "-q");
    const place = (path: string) => join(top, path);
    const stat = (path: string) => { const { mode, size, mtimeMs, ctimeMs, ino } = lstatSync(place(path)); const kind = (mode & 0o170000) === 0o040000 ? "folder" : (mode & 0o170000) === 0o120000 ? "link" : "file"; return { kind, bytes: size, size, executable: (mode & 0o111) !== 0, modifiedMs: mtimeMs, changedMs: ctimeMs, inode: String(ino) }; };
    const asks = ((ask: { what: string; path: string; from?: number; length?: number; to?: string }, bytes?: Uint8Array) => {
      const none = new Uint8Array();
      try {
        switch (ask.what) {
          case "list": return { value: readdirSync(place(ask.path)).map((name) => ({ name, ...stat(`${ask.path}/${name}`) })), bytes: none };
          case "read": { const whole = readFileSync(place(ask.path)); return { value: null, bytes: new Uint8Array(whole.subarray(ask.from ?? 0, (ask.from ?? 0) + (ask.length ?? whole.length))) }; }
          case "write": mkdirSync(join(place(ask.path), ".."), { recursive: true }); rmSync(place(ask.path), { force: true }); writeFileSync(place(ask.path), bytes ?? none); return { value: { created: true }, bytes: none };
          case "mkdir": mkdirSync(place(ask.path), { recursive: true }); return { value: null, bytes: none };
          case "remove": rmSync(place(ask.path), { recursive: true }); return { value: null, bytes: none };
          default: throw new Error(ask.what);
        }
      } catch (error) { const { code } = error as NodeJS.ErrnoException; if (code) throw new AskError(code as never, String(error)); throw error; }
    }) as unknown as Asks;
    const to = await Repository.open(new GitFiles(asks, "a"));
    const tip = await to.takeBranch("work/x", new GitObjects(new GitFiles(asks, "b")));
    expect(tip).toBe(run(b, "rev-parse", "work/x"));
    expect(run(a, "log", "--format=%s", "work/x").split("\n")).toEqual(["three", "two", "one"]);
    expect(run(a, "show", "work/x:d/two")).toBe("2");
    expect([run(a, "branch", "--show-current"), run(a, "status", "--porcelain"), run(a, "fsck", "--strict")]).toEqual(["main", "", ""]);
    await expect((await Repository.open(new GitFiles(asks, "a"))).takeBranch("work/x", new GitObjects(new GitFiles(asks, "b")))).rejects.toThrow();
  });
});

describe("copies in work", () => {
  const repository = async () => {
    const all = await shop();
    const folder = all.services.workspaceManager.folder(all.space, all.id);
    run(folder, "init", "-q", "-b", "main"); all.write(all.id, "a.txt", "a\n"); all.write(all.id, ".mcp.json", "{}"); run(folder, "add", "."); run(folder, "commit", "-qm", "first");
    return { ...all, folder };
  };
  const copiesNow = async ({ ada, id }: Awaited<ReturnType<typeof shop>>) => (await ada.call("workspaces.list", {})).filter(({ copyOf }) => copyOf === id);

  it("makes the copy before the first message is read, with a branch, and takes it over", async () => {
    const all = await repository();
    const { ada, server, id, folder, read, space, services } = all;
    expect(services.workspaceManager.hasGit).toBe(true);
    const { id: talk, workspaceId } = await ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId: id, ownCopy: true });
    expect(workspaceId).toBe(id);
    server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "write", args: { path: "new.txt", content: "new\n" } }] });
    await ada.call("conversations.send", { id: talk, text: "Write it" });
    const view = await ada.settled(talk);
    const mine = view.conversation.workspaceId as string;
    expect(mine).not.toBe(id);
    expect([read(mine, "new.txt"), read(id, "new.txt")]).toEqual(["new\n", null]);
    expect(view.events.filter((event) => event.kind === "notice" && event.body.label === "copy")).toHaveLength(1);
    expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain('You work in a copy of the workspace');
    const [copy] = await copiesNow(all);
    expect(copy?.copy).toMatchObject({ conversationId: talk, branch: expect.stringMatching(/^work\/[a-z0-9-]+-[a-z0-9]{4}$/) });
    const branch = copy?.copy?.branch as string;
    expect(run(services.workspaceManager.folder(space, mine), "branch", "--show-current")).toBe(branch);
    all.write(mine, ".mcp.json", '{"a":1}');
    const seen = await ada.call("workspaces.compare", { id: mine });
    expect([seen.files.map(({ path }) => path), seen.protected]).toEqual([["new.txt"], [".mcp.json"]]);
    const take = () => ada.call("workspaces.bringBack", { id: mine, stamp: seen.stamp, way: "branch", choices: {} });
    await expect(take()).rejects.toThrow("Enter your name and address for commits first.");
    expect(run(services.workspaceManager.folder(space, mine), "log", "--format=%s")).toBe("first");
    await ada.call("settings.update", { git: { forAssistant: false, name: "Ada", email: "ada@example.com" } });
    expect(await take()).toEqual({ files: 2, branch });
    expect([run(folder, "branch", "--show-current"), run(folder, "status", "--porcelain"), run(folder, "show", `${branch}:new.txt`), run(folder, "show", `${branch}:.mcp.json`), run(folder, "log", "-1", "--format=%an <%ae>", branch)]).toEqual(["main", "", "new", '{"a":1}', "Ada <ada@example.com>"]);
    // A second time it gets a name of its own.
    all.write(mine, "more.txt", "more\n");
    const second = await ada.call("workspaces.bringBack", { id: mine, stamp: (await ada.call("workspaces.compare", { id: mine })).stamp, way: "branch", choices: {} });
    expect(second.files).toBe(1);
    expect(second.branch).not.toBe(branch);
    expect(run(folder, "show", `${second.branch}:more.txt`)).toBe("more");
    // Nothing is left in it, so it goes with its conversation.
    await ada.call("conversations.delete", { id: talk, keepItems: false });
    await until("the copy is gone", async () => (await copiesNow(all)).length === 0);
  }, 90_000);

  it("gives two jobs a copy each, and a fork the files as they are", async () => {
    const all = await shop();
    const { ada, server, id, read, write } = all;
    write(id, "a.txt", "a\n");
    server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "write", args: { path: "same.txt", content: `${JSON.stringify(request.messages.findLast(({ role }) => role === "user")).includes("second job") ? "two" : "one"}\n` } }] });
    const jobs = await Promise.all(["first job", "second job"].map((prompt) => ada.call("jobs.create", { prompt, title: prompt, workspaceId: id, mode: "accept-edits", ownCopy: true })));
    await until("both end", async () => (await ada.call("jobs.list", {})).every(({ state }) => state === "finished"));
    const done = await ada.call("jobs.list", {});
    const places = jobs.map((job) => done.find((each) => each.id === job.id)?.workspaceId as string);
    expect(new Set([...places, id]).size).toBe(3);
    expect(places.map((place) => read(place, "same.txt"))).toEqual(["one\n", "two\n"]);
    expect(read(id, "same.txt")).toBeNull();
    const talk = done.find((each) => each.id === jobs[0]?.id)?.conversationId as string;
    const fork = await ada.call("conversations.fork", { id: talk, ownCopy: true });
    await ada.call("conversations.send", { id: fork.id, text: "second job" });
    const place = (await ada.settled(fork.id)).conversation.workspaceId as string;
    expect([read(place, "same.txt"), read(places[0] as string, "same.txt"), places.includes(place)]).toEqual(["two\n", "one\n", false]);
    // With changes a copy stays when its conversation goes.
    await ada.call("conversations.delete", { id: fork.id, keepItems: false });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await copiesNow(all)).toHaveLength(3);
  }, 90_000);

  it("refuses before anything is made", async () => {
    const { ada, id, write, space } = await shop();
    const count = () => [space.conversations.all().length, space.db.all("SELECT id FROM workspaces").length, space.db.all("SELECT id FROM jobs").length];
    const before = count();
    await expect(ada.call("conversations.create", { kind: "chat", ownCopy: true })).rejects.toThrow("Only agent work");
    await expect(ada.call("conversations.create", { kind: "agent", workspaceId: id, incognito: true, ownCopy: true })).rejects.toThrow("incognito");
    write(id, ".git", "gitdir: /elsewhere\n");
    await expect(ada.call("jobs.create", { prompt: "x", workspaceId: id, mode: "ask", ownCopy: true })).rejects.toThrow("linked git worktree");
    expect(count()).toEqual(before);
  }, 60_000);

  it("keeps one copy for a start, leaves runs out while it has changes, and clears it", async () => {
    const all = await shop();
    const { ada, server, id, read, write, space } = all;
    write(id, "a.txt", "0\n");
    server.model.script = () => ({ text: "Nothing to do." });
    const start = { name: "Tidy", enabled: true, when: { kind: "address", check: "secret", perHour: 60 }, does: { kind: "agent", workspaceId: id, ownCopy: true, mode: "accept-edits", limits: { turns: 5, minutes: 5 }, web: false, hosts: false }, prompt: "Look", model: null, ifStillGoing: "after", withLast: false, tellMe: "always", whenAsked: "refuse", tools: [] as string[] } as const;
    await expect(ada.call("starts.save", { start: { ...start, does: { ...start.does, ownCopy: false } } })).rejects.toThrow("only in a copy of its own");
    const { id: made } = await ada.call("starts.save", { start });
    const last = async () => (await ada.call("starts.history", { id: made }))[0];
    let place = "";
    for (let round = 1; round <= 3; round++) {
      write(id, "a.txt", `${round}\n`);
      const began = await ada.call("starts.runNow", { id: made });
      await until(`run ${round}`, async () => { const run = await last(); return run?.id === began.id && run.state === "finished"; });
      const copies = await copiesNow(all);
      expect(copies).toHaveLength(1);
      expect(copies[0]?.copy?.conversationId).toBeNull();
      place = copies[0]?.id as string;
      expect(read(place, "a.txt")).toBe(`${round}\n`);
    }
    write(place, "found.txt", "x\n");
    for (let round = 0; round < 6; round++) {
      const began = await ada.call("starts.runNow", { id: made });
      await until("left out", async () => { const run = await last(); return run?.id === began.id && run.state === "skipped"; });
      expect((await last())?.reason).toBe("Its copy has changes you have not brought back.");
    }
    expect((await ada.call("starts.list", {}))[0]?.enabled).toBe(true);
    rmSync(all.at(place, "found.txt"));
    // Seven days pass: a clean copy goes, one with a change stays.
    const other = await all.copy();
    write(other, "kept.txt", "x\n");
    space.db.run("UPDATE workspaces SET last_used_at = '2020-01-01T00:00:00.000Z'");
    await copyWork(all.services).clean(space);
    expect((await copiesNow(all)).map((each) => each.id)).toEqual([other]);
    await ada.call("starts.runNow", { id: made });
    await until("a new copy", async () => (await copiesNow(all)).length === 2 && (await last())?.state === "finished");
    await ada.call("starts.delete", { id: made });
    await until("gone with its start", async () => (await copiesNow(all)).length === 1);
  }, 120_000);

  it("sets a copy free when its original goes", async () => {
    const { ada, space, id, copy, write } = await shop();
    await ada.call("workspaces.update", { id, hosts: ["example.com"] }).catch(() => ada.confirmed("workspaces.update", { id, hosts: ["example.com"] }));
    const mine = await copy();
    write(mine, "x.txt", "x\n");
    space.db.run("INSERT INTO approval_rules (id, version, hash, updated_at, workspace_id, rule) VALUES ('r', 1, '', '', ?, 'npm test')", id);
    await ada.call("workspaces.delete", { id });
    const [left] = await ada.call("workspaces.list", {});
    expect(left).toMatchObject({ id: mine, trusted: true, hosts: ["example.com"] });
    expect(left?.copyOf ?? null).toBeNull();
    expect(space.db.all("SELECT workspace_id, rule FROM approval_rules")).toEqual([{ workspace_id: mine, rule: "npm test" }]);
  }, 60_000);
});
