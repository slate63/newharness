import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { FrameWire } from "@newharness/nethelper";
import type { FolderMode, FromHolder, HeldFolder, HolderCall } from "@newharness/protocol/holder";
import { makeIdentity } from "@newharness/protocol/holder-channel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { carryOut, Holder, type HolderOptions, mayLink, nameRefusal, type OwnFolder, type Question, stricter, told, verdict } from "../src/index.ts";
import { held } from "./held.ts";
import { Side, wires } from "./made-up.ts";

const system = process.platform, windows = system === "win32", mac = system === "darwin";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const signal = new AbortController().signal;
const closed = "This folder cannot be linked, because it holds more than one piece of work or things that must stay private.";
let base: string, root: string;
beforeEach(() => { base = realpathSync.native(mkdtempSync(join(tmpdir(), "nh-rules-"))); root = join(base, "linked"); mkdirSync(root); });
afterEach(() => { rmSync(base, { recursive: true, force: true, maxRetries: 10 }); });
const put = (path: string, text = path) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text); };

describe("which folders can be linked", () => {
  const refused: [NodeJS.Platform, string, string[], string[]][] = [
    ["darwin", "/Users/ada", ["/", "/Users", "/Users/ada", "/users/ADA", "/Users/bob", "/Users/ada/.ssh", "/Users/ada/.ssh/x", "/Users/ada/.aws", "/Users/ada/.claude/a/b", "/Users/ada/.SSH", "/Users/bob/.ssh", "/Users/ada/Library", "/Users/ada/library/Mail", "/System", "/System/Volumes/Data/Users/ada/projects", "/Library/x", "/Applications", "/usr/local", "/bin", "/sbin", "/etc", "/var/x", "/private/tmp", "/opt/homebrew", "/Volumes", "/Volumes/USB", "/Users/ada/projects/../.ssh"], ["/Users/ada/projects/a", "/Users/ada/Documents", "/Volumes/USB/work", "/Users/ada/projects/.hidden"]],
    ["linux", "/home/ada", ["/", "/home", "/home/ada", "/home/bob", "/home/ada/.ssh", "/home/ada/.config/x", "/etc", "/usr/x", "/bin", "/sbin", "/lib", "/var/lib", "/root", "/root/x", "/boot", "/proc/1", "/sys", "/dev/shm", "/run/x"], ["/home/ada/projects/a", "/folders/work", "/srv/a"]],
    ["linux", "/data/homes/ada", ["/data", "/data/homes", "/data/homes/ada", "/data/homes/ada/.ssh"], ["/data/homes/ada/a"]],
    ["win32", "C:\\Users\\ada", ["C:\\", "D:\\", "C:\\Users", "C:\\Users\\ada", "c:\\users\\ADA", "C:/Users/ada", "C:\\Users\\bob", "C:\\Users\\ada\\.ssh", "C:\\Users\\ada\\AppData", "C:\\Users\\ada\\appdata\\Local\\x", "C:\\Windows", "C:\\WINDOWS\\System32", "C:\\Program Files", "C:\\Program Files (x86)\\x", "C:\\ProgramData\\x", "\\\\nas\\share\\x", "\\\\?\\C:\\Users\\ada\\x"], ["C:\\Users\\ada\\projects\\a", "D:\\work"]],
  ];
  it.each(refused.filter(([each]) => each !== system))("by the table for %s, home %s", (each, home, no, yes) => {
    for (const path of no) expect(mayLink(path, [], each, { home }), path).toMatchObject({ ok: false });
    for (const path of yes) expect(mayLink(path, [], each, { home }), path).toMatchObject({ ok: true });
    const a = yes[0] as string;
    for (const linked of [a, `${a}/x`, a.slice(0, -2)]) expect(mayLink(a, [linked], each, { home }), linked).toEqual({ ok: false, reason: closed });
    expect(mayLink(a, [`${a}2`], each, { home }).ok).toBe(true);
    expect(mayLink(a, [], each, { home, own: [`${a}/app`] }).ok).toBe(false);
    expect(mayLink("projects", [], each, { home }).ok).toBe(false);
  });
  it("by the real folders of this computer, whatever leads to them", () => {
    const home = homedir(), work = mkdtempSync(join(home, "nh-work-")), keys = mkdtempSync(join(home, ".nh-keys-")), dots = mkdtempSync(join(home, "nh-dots-"));
    const dot = join(home, ".nh-dot");
    const kind = windows ? "junction" : "dir";
    try {
      mkdirSync(join(work, "project")); mkdirSync(join(work, "other")); mkdirSync(join(keys, "in")); mkdirSync(join(dots, "conf", "deep"), { recursive: true });
      symlinkSync(join(dots, "conf"), dot, kind);
      const link = (to: string) => { const at = join(work, `link${readdirSync(work).length}`); symlinkSync(to, at, kind); return at; };
      const real = realpathSync.native(join(work, "project"));
      expect(mayLink(real, [], system)).toEqual({ ok: true, host: real });
      expect(mayLink(link(real), [], system)).toEqual({ ok: true, host: real });
      const no: Record<string, string> = {
        home, "above home": join(home, ".."), keys, "in keys": join(keys, "in"), "link to keys": link(keys), "link into keys": link(join(keys, "in")), "link to home": link(home),
        "what a dotted link leads to": join(dots, "conf"), "below that": join(dots, "conf", "deep"), "around that": dots,
        "top": windows ? "C:\\" : "/", "link to a system folder": link(windows ? "C:\\Windows" : "/etc"),
        ...(mac ? { library: join(home, "Library"), "library, other case": join(home, "LIBRARY"), "keys, other case": keys.toUpperCase().replace(home.toUpperCase(), home), "home by the data disk": `/System/Volumes/Data${home}`, "temporary folder": tmpdir() } : {}),
        ...(windows ? { AppData: join(home, "AppData"), "the app data of the environment": process.env.LOCALAPPDATA as string, "keys, other case": keys.toUpperCase(), "windows by its variable": process.env.SystemRoot as string, "a project over the network": `\\\\localhost\\C$${real.slice(2)}`, "by the device": `\\\\?\\${real}` } : {}),
      };
      for (const [what, path] of Object.entries(no)) { const answer = mayLink(path, [], system); console.log(`${system} link ${what}: ${JSON.stringify(answer)}`); if (what !== "by the device") expect(answer.ok, what).toBe(false); }
      for (const other of [work, real, link(real), join(real, "..", "project")]) expect(mayLink(real, [other], system).ok, other).toBe(false);
      expect(mayLink(work, [real], system).ok).toBe(false);
      expect(mayLink(real, [join(work, "other")], system).ok).toBe(true);
      writeFileSync(join(work, "file"), ""); for (const path of [join(work, "none"), join(work, "file")]) expect(mayLink(path, [], system).ok).toBe(false);
      if (system === "linux") {
        // The same folder mounted a second time has no link in its path.
        const mount = join(work, "mounted"); mkdirSync(mount); mkdirSync(join(work, "m2"));
        execFileSync("sudo", ["mount", "--bind", keys, mount]);
        try { expect(mayLink(mount, [], system).ok).toBe(false); expect(mayLink(join(mount, "in"), [], system).ok).toBe(false); } finally { execFileSync("sudo", ["umount", mount]); }
        execFileSync("sudo", ["mount", "--bind", home, join(work, "m2")]);
        try { expect(mayLink(join(work, "m2"), [], system).ok).toBe(false); expect(mayLink(join(work, "m2", keys.slice(home.length)), [], system).ok).toBe(false); } finally { execFileSync("sudo", ["umount", join(work, "m2")]); }
      }
    } finally { rmSync(dot, { force: true, recursive: true }); for (const each of [work, keys, dots]) rmSync(each, { recursive: true, force: true }); }
  });
});

describe("names and modes", () => {
  it("refuses a protected name under every spelling", () => {
    for (const each of ["linux", "darwin", "win32"] as const) {
      for (const path of [".GIT/hooks/x", "sub/.git/config", ".\uff47it/config", ".git\u200b/config", ".g\u00adit/x", ".g\u034fit/x", "\uff0egit/x", "\u2024git/x", ".G\u0131T/x", ".git./x", ".git /x", "git~1/x", ".v\u017fcode/x", ".VSCODE/tasks.json", ".Bashrc", ".mcp.json", ".AGENTS/x", ".npmrc", "a\u202eb", "a\nb", "a\x07", "\u{e0041}x", "x\ud800"]) expect(nameRefusal(path, each), `${each} ${JSON.stringify(path)}`).toBeTruthy();
      for (const path of ["a.txt", "src/plan.md", "\u00fcber/\u00e9.md", "\u65e5\u672c.txt", "github/x", ".gitignore", ".github/w.yml", "a b.txt", "~$x.docx", "sub/.npmrc", "COM.txt", "console.log"]) expect(nameRefusal(path, each), `${each} ${path}`).toBeUndefined();
    }
    for (const path of [".git::$INDEX_ALLOCATION/x", "GIT~1/config", "NUL", "nul.txt", "a/CON", "com1.log", "LPT\u00b9", "NUL .txt", "a.txt.", "a ", "a:b", "x/..\\..\\y", "C:x", "LONGNA~2.TXT", "a?", "CONOUT$"]) { expect(nameRefusal(path, "win32"), path).toBeTruthy(); }
    if (!windows) for (const path of ["NUL", "a.txt.", "a:b"]) expect(nameRefusal(path, "linux"), path).toBeUndefined();
  });
  it("lets the stricter mode hold", () => {
    const modes: FolderMode[] = ["plan", "ask", "accept-edits", "auto-run"];
    for (const [i, a] of modes.entries()) for (const [j, b] of modes.entries()) expect(stricter(a, b)).toBe(modes[Math.min(i, j)]);
    const write = (path: string): HolderCall => ({ do: "writeText", path: `/workspace/${path}`, text: "", base: null });
    const says = (call: HolderCall, mode: FolderMode, conversation: FolderMode, on: NodeJS.Platform = "linux", more: Partial<HeldFolder> = {}) => verdict(call, held({ mode, ...more }), conversation, on);
    for (const mode of modes) { expect(says(write("a"), "plan", mode)).toBe("refuse"); expect(says(write("a"), mode, "plan")).toBe("refuse"); expect(says(write("a"), mode, mode, "win32")).toBe("refuse"); expect(says({ do: "readText", path: "/workspace/a" }, mode, mode, "win32")).toBe("allow"); }
    expect([says(write("a"), "ask", "auto-run"), says(write("a"), "auto-run", "ask"), says(write("a"), "accept-edits", "auto-run")]).toEqual(["ask", "ask", "allow"]);
    for (const path of [".env", ".env.local", "x/.ENV", "\uff0eenv", ".e\u200dnv", "a.PEM", "b.key", "id_rsa", "ID_ed25519", ".netrc", "sub/.npmrc"]) for (const mode of ["accept-edits", "auto-run"] as const) {
      if (!/\u200d/.test(path)) expect(says(write(path), mode, mode), path).toBe("ask");
      for (const call of [{ do: "readText", path: `/workspace/${path}` }, { do: "readBytes", path: `/workspace/${path}`, limit: 1 }, { do: "search", mode: "content", pattern: "x", limit: 1, path: `/workspace/${path}` }] as HolderCall[]) expect(says(call, mode, mode), `${call.do} ${path}`).toBe("ask");
    }
    for (const path of [".env::$DATA", ".env.", ".env ", "ENV~1", "x\\.env"]) expect(says({ do: "readText", path: `/workspace/${path}` }, "auto-run", "auto-run", "win32"), path).toBe("refuse");
    expect(says({ do: "remove", path: "/workspace/a", base: sha("") }, "auto-run", "auto-run")).toBe("ask");
    expect(says({ do: "run", command: "x", environment: {}, timeoutMs: 1, hosts: [], files: null }, "auto-run", "auto-run")).toBe("refuse");
    for (const call of [{ do: "mirror.clear" }, { do: "program.stop" }, { do: "dance" }, { do: "readText", path: "/attachments/x" }, { do: "readText", path: "/workspace/../x" }, { do: "readText", path: "/workspacex" }] as HolderCall[]) expect(says(call, "auto-run", "auto-run"), JSON.stringify(call)).toBe("refuse");
    expect(says({ do: "list", path: "/workspace" }, "auto-run", "auto-run", "linux", { paused: true })).toBe("refuse");
    expect(told(held()).instructionFiles).toEqual([]); expect(told(held({ trusted: true })).instructionFiles).toEqual(["AGENTS.md"]); expect(told(held(), "win32").mode).toBe("plan");
  });
});

describe("the calls", () => {
  const does = (call: HolderCall, more: Partial<HeldFolder> = {}) => carryOut(call, { held: held({ mode: "auto-run", ...more }), host: root }, { signal });
  it("read as a workspace does", async () => {
    put("a.txt", "one\ntwo"); put("deep/b.txt", "needle"); put("n\u00fc.txt", "x"); writeFileSync(join(root, "bin"), Buffer.from([1, 0, 2]));
    expect(await does({ do: "readText", path: "/workspace/a.txt" })).toEqual({ text: "one\ntwo", bytes: 7, lines: 2, hash: sha("one\ntwo") });
    expect(Buffer.from(await does({ do: "readBytes", path: "/workspace/bin", limit: 3 }) as Uint8Array)).toEqual(Buffer.from([1, 0, 2]));
    await expect(does({ do: "readBytes", path: "/workspace/bin", limit: 2 })).rejects.toThrow("/workspace/bin is 0.0 MB, too large to read whole.");
    await expect(does({ do: "readText", path: "/workspace/bin" })).rejects.toThrow("/workspace/bin is not a text file.");
    await expect(does({ do: "readText", path: "/workspace/none" })).rejects.toThrow("/workspace/none does not exist.");
    expect(await Promise.all(["a.txt", "deep", "none", "a.txt/x"].map((path) => does({ do: "exists", path: `/workspace/${path}` })))).toEqual([true, true, false, false]);
    expect(await does({ do: "list", path: "/workspace" })).toEqual([{ name: "deep", path: "/workspace/deep", kind: "folder", bytes: 0 }, { name: "a.txt", path: "/workspace/a.txt", kind: "file", bytes: 7 }, { name: "bin", path: "/workspace/bin", kind: "file", bytes: 3 }, { name: "n\u00fc.txt", path: "/workspace/n\u00fc.txt", kind: "file", bytes: 1 }]);
    expect(await does({ do: "hash", path: "/workspace/none" })).toBe(null);
    expect(await does({ do: "search", mode: "content", pattern: "needle", limit: 5 })).toEqual({ hits: ["deep/b.txt:1:needle"], more: false });
    expect(await does({ do: "search", mode: "names", pattern: "*.txt", path: "/workspace/deep", limit: 5 })).toEqual({ hits: ["/workspace/deep/b.txt"], more: false });
    expect(await does({ do: "search", mode: "content", pattern: "needle", path: "/workspace/deep/b.txt", limit: 5 })).toEqual({ hits: ["/workspace/deep/b.txt:1:needle"], more: false });
    expect(await does({ do: "turn", eventId: "e" })).toEqual({ place: "here", move: "so" });
  });
  it("leave files with secrets out of a search and say so", async () => {
    put(".env", "zebra"); put("a.txt", "x");
    expect(await does({ do: "search", mode: "content", pattern: "zebra", limit: 5 })).toEqual({ hits: [], more: false, note: "[Left out: 1 file that often holds secrets.]" });
    put("deep/ID_rsa", "zebra");
    expect(await does({ do: "search", mode: "content", pattern: "zebra", limit: 5 })).toMatchObject({ hits: [], note: "[Left out: 2 files that often hold secrets.]" });
    expect(await does({ do: "search", mode: "content", pattern: "zebra", path: "/workspace/.env", limit: 5 })).toMatchObject({ hits: ["/workspace/.env:1:zebra"] });
  });
  it("follow no link, and go through none", async () => {
    mkdirSync(join(base, "outside")); writeFileSync(join(base, "outside", "s.txt"), "secret"); put("a.txt", "a");
    symlinkSync(join(base, "outside"), join(root, "way"), windows ? "junction" : "dir");
    if (!windows) symlinkSync(join(base, "outside", "s.txt"), join(root, "l.txt"));
    const paths = ["way/s.txt", ...(windows ? [] : ["l.txt"])];
    for (const path of paths) for (const call of [{ do: "readText" }, { do: "readBytes", limit: 100 }, ...(windows ? [] : [{ do: "writeText", text: "x", base: sha("secret") }, { do: "remove", base: sha("secret") }, { do: "move", to: "/workspace/m", base: sha("secret") }])]) await expect(does({ ...call, path: `/workspace/${path}` } as HolderCall), `${call.do} ${path}`).rejects.toThrow();
    await expect(does({ do: "list", path: "/workspace/way" })).rejects.toThrow();
    expect(await does({ do: "exists", path: "/workspace/way/s.txt" })).toBe(false);
    expect(await does({ do: "search", mode: "content", pattern: "secret", limit: 5 })).toEqual({ hits: [], more: false });
    if (!windows) { await expect(does({ do: "makeFolder", path: "/workspace/way/new" })).rejects.toThrow(); await expect(does({ do: "move", path: "/workspace/a.txt", to: "/workspace/way/a.txt", base: sha("a") })).rejects.toThrow(); }
    expect([readdirSync(join(base, "outside")), readFileSync(join(base, "outside", "s.txt"), "utf8")]).toEqual([["s.txt"], "secret"]);
    // The linked folder itself, and one above it, replaced by a link.
    renameSync(root, `${root}-old`); symlinkSync(join(base, "outside"), root, windows ? "junction" : "dir");
    await expect(does({ do: "readText", path: "/workspace/s.txt" })).rejects.toThrow("The folder is not there any more. Choose it again in Folders.");
    rmSync(root);
  });
  it.runIf(windows)("notice a swap in and back again during one look, of the folder and of those above it", async () => {
    const { steadily } = await import("@newharness/sandbox");
    mkdirSync(join(base, "one", "two", "work"), { recursive: true }); writeFileSync(join(base, "one", "two", "work", "f"), "INSIDE");
    mkdirSync(join(base, "bad", "two", "work"), { recursive: true }); writeFileSync(join(base, "bad", "two", "work", "f"), "OUTSIDE");
    const work = join(base, "one", "two", "work");
    for (const [place, to] of [["one", "bad"], ["one/two", "bad/two"], ["one/two/work", "bad/two/work"]] as const) {
      const at = join(base, place), seen: string[] = [];
      const result = steadily(work, () => {
        const first = seen.length === 0;
        if (first) { renameSync(at, `${at}-away`); symlinkSync(join(base, to), at, "junction"); }
        const text = readFileSync(join(work, "f"), "utf8"); seen.push(text);
        if (first) { rmSync(at); renameSync(`${at}-away`, at); }
        return text;
      });
      console.log(`win32 one look, ${place} swapped: saw ${seen.join(", ")}, gave ${result}`); expect([seen[0], result]).toEqual(["OUTSIDE", "INSIDE"]);
    }
  });
  it.runIf(windows)("do not even touch what a link leads to", async () => {
    // A pipe stands for another computer: opening it is noticed on the other side.
    const pipe = `\\\\.\\pipe\\nh-${process.pid}`; let came = 0;
    const listening = createServer((socket) => { came++; socket.on("error", () => {}); socket.destroy(); });
    await new Promise<void>((done) => { listening.listen(pipe, done); });
    const settle = () => new Promise((done) => { setTimeout(done, 200); });
    try {
      symlinkSync(pipe, join(root, "l.txt"), "file"); symlinkSync(pipe, join(root, "d"), "dir");
      for (const path of ["l.txt", "d", "d/x.txt"]) for (const call of [{ do: "readText" }, { do: "readBytes", limit: 9 }, { do: "list" }, { do: "hash" }, { do: "exists" }, { do: "search", mode: "content", pattern: "x", limit: 5 }]) await does({ ...call, path: `/workspace/${path}` } as HolderCall).catch(() => {});
      await does({ do: "search", mode: "content", pattern: "x", limit: 5 }); await settle();
      console.log(`win32 link to a pipe: touched ${came} times by the calls`); expect(came).toBe(0);
      for (const name of ["l.txt", "d"]) try { closeSync(openSync(join(root, name), "r")); } catch (error) { console.log(`win32 control ${name}: ${(error as Error).message}`); }
      await settle(); console.log(`win32 control: touched ${came} times by plain opening`); expect(came).toBeGreaterThan(0);
    } finally { listening.close(); }
  });
  it.skipIf(windows)("move a folder with all that is in it to another folder, and leave the process where it stood", async () => {
    const { openFiles } = await import("@newharness/core/workspace/files");
    put("one/deep/a.sh", "run"); chmodSync(join(root, "one/deep/a.sh"), 0o755); put("one/b.bin", "x".repeat(3_000_000)); mkdirSync(join(root, "one/empty")); mkdirSync(join(root, "two")); symlinkSync("../nowhere", join(root, "one/l"));
    if (mac) execFileSync("xattr", ["-w", "com.apple.quarantine", "0081;0;x;", join(root, "one/b.bin")]);
    const before = lstatSync(join(root, "one/b.bin")), stood = process.cwd(), files = openFiles(root, { caller: "person" });
    await files.move("one", "two/three");
    const after = lstatSync(join(root, "two/three/b.bin"));
    expect([readdirSync(root), readdirSync(join(root, "two/three")).sort(), readFileSync(join(root, "two/three/deep/a.sh"), "utf8"), lstatSync(join(root, "two/three/deep/a.sh")).mode & 0o777, after.size, Math.abs(after.mtimeMs - before.mtimeMs) < 1000, readlinkSync(join(root, "two/three/l"))]).toEqual([["two"], ["b.bin", "deep", "empty", "l"], "run", 0o755, 3_000_000, true, "../nowhere"]);
    expect(process.cwd()).toBe(stood); expect(after.ino).toBe(before.ino);
    if (mac) expect(execFileSync("xattr", [join(root, "two/three/b.bin")], { encoding: "utf8" })).toContain("com.apple.quarantine");
    // Up and down between folders that share none, some or all of the way; and what is there already stays.
    put("p/q/r/f", "f"); mkdirSync(join(root, "p/s/t"), { recursive: true });
    for (const [from, to] of [["p/q/r/f", "p/s/t/g"], ["p/s/t/g", "g"], ["g", "p/q/r/h"], ["p/q/r/h", "p/q/i"], ["p/q/i", "p/q/j"], ["p/q", "two/q"], ["two/q", "p/s/t/q"]] as const) { await files.move(from, to); expect([existsSync(join(root, from)), existsSync(join(root, to))], `${from} ${to}`).toEqual([false, true]); }
    put("there", "old"); await expect(files.move("p/s/t/q/j", "there")).rejects.toMatchObject({ fileCode: "EEXIST" });
    // A step that fails on the way brings it back whole.
    if (mac) { chmodSync(join(root, "p/s"), 0o555); await expect(files.move("p/s/t/q/j", "k")).rejects.toThrow(); chmodSync(join(root, "p/s"), 0o755); }
    expect([readFileSync(join(root, "p/s/t/q/j"), "utf8"), readFileSync(join(root, "there"), "utf8"), readdirSync(root, { recursive: true }).map(String).filter((name) => name.includes(".nh-"))]).toEqual(["f", "old", []]);
    // Where the folder it stood in is gone, the process ends up at the top and never in the linked folder.
    const lost = join(base, "lost"); mkdirSync(lost); process.chdir(lost); rmSync(lost, { recursive: true });
    try { expect((await files.stat("there"))?.bytes).toBe(3); if (mac) expect(process.cwd()).toBe("/"); } finally { process.chdir(stood); }
  });
  it.skipIf(windows)("change files, and nothing that is another by now", async () => {
    put("a.txt", "one");
    expect(await does({ do: "writeText", path: "/workspace/n/b.txt", text: "new", base: null })).toEqual({ created: true });
    expect(await does({ do: "writeText", path: "/workspace/a.txt", text: "two", base: sha("one") })).toEqual({ created: false });
    for (const call of [{ do: "writeText", path: "/workspace/a.txt", text: "x", base: sha("one") }, { do: "writeText", path: "/workspace/a.txt", text: "x", base: null }, { do: "move", path: "/workspace/a.txt", to: "/workspace/c", base: sha("one") }, { do: "remove", path: "/workspace/a.txt", base: sha("one") }] as HolderCall[]) await expect(does(call), call.do).rejects.toMatchObject({ code: "conflict", message: "/workspace/a.txt has changed since. Nothing was changed." });
    await expect(does({ do: "move", path: "/workspace/a.txt", to: "/workspace/n/b.txt", base: sha("two") })).rejects.toThrow("/workspace/n/b.txt exists already.");
    await does({ do: "move", path: "/workspace/a.txt", to: "/workspace/x/y/c.txt", base: sha("two") });
    await does({ do: "makeFolder", path: "/workspace/p/q" });
    await does({ do: "remove", path: "/workspace/n/b.txt", base: sha("new") });
    expect([readFileSync(join(root, "x/y/c.txt"), "utf8"), existsSync(join(root, "a.txt")), existsSync(join(root, "n/b.txt")), lstatSync(join(root, "p/q")).isDirectory()]).toEqual(["two", false, false, true]);
    await expect(does({ do: "writeText", path: "/workspace/.GIT/hooks/x", text: "x", base: null })).rejects.toMatchObject({ problem: "refused", message: "/workspace/.GIT/hooks/x is protected and cannot be changed." });
    await expect(does({ do: "writeText", path: "/workspace/z", text: "x", base: null }, { mode: "plan" })).rejects.toMatchObject({ problem: "refused" });
  });
  it("refuse a spelling that only the disk takes for the name", async () => {
    // As a disk would that knows more spellings than the rules: here two names of one file, of which one is not listed.
    if (windows) {
      put("averylongname.env"); let short = "";
      try { short = execFileSync("cmd", ["/c", "dir", "/x", root], { encoding: "utf8" }); } catch { /* shown below */ }
      console.log("win32 short names:", /AVERYL~\d\.ENV/i.exec(short)?.[0] ?? "none on this disk");
      for (const path of ["AVERYL~1.ENV", "averylongname.env.", "averylongname.env::$DATA", "x\\..\\averylongname.env"]) await expect(does({ do: "readText", path: `/workspace/${path}` }), path).rejects.toMatchObject({ problem: "refused" });
    }
    if (mac) {
      put(".env", "zebra");
      console.log("darwin takes .ENV for .env:", existsSync(join(root, ".ENV")), "and a full-width one:", existsSync(join(root, ".\uff45nv")), "a long s:", (() => { put("s.txt"); return existsSync(join(root, "\u017f.txt")); })());
      // The rules see through this one, so it is judged as .env. What they would not see through is refused by its real name.
      expect(verdict({ do: "readText", path: "/workspace/.ENV" }, held(), "auto-run")).toBe("ask");
    }
  });
  it.runIf(mac)("hold on a Mac's older kind of disk too, which passes over characters that cannot be seen", async () => {
    const image = join(base, "old.dmg"), disks = mkdtempSync(join(homedir(), "nh-disks-")), at = join(disks, "old");
    execFileSync("hdiutil", ["create", "-size", "20m", "-fs", "HFS+", "-volname", "old", image]); mkdirSync(at); execFileSync("hdiutil", ["attach", "-nobrowse", "-mountpoint", at, image]);
    try {
      const linked = join(at, "work"); mkdirSync(join(linked, ".git"), { recursive: true }); writeFileSync(join(linked, ".env"), "zebra"); writeFileSync(join(linked, "a.txt"), "a");
      const own = { held: held({ mode: "auto-run" }), host: realpathSync.native(linked) };
      console.log("HFS+ takes .e<200d>nv for .env:", existsSync(join(linked, ".e\u200dnv")), JSON.stringify(mayLink(linked, [], system))); expect(mayLink(linked, [], system).ok).toBe(true);
      expect(verdict({ do: "readText", path: "/workspace/.e\u200dnv" }, held(), "auto-run")).toBe("ask");
      await expect(carryOut({ do: "writeText", path: "/workspace/.g\u200dit/config", text: "x", base: null }, own, { signal })).rejects.toMatchObject({ problem: "refused" });
      await carryOut({ do: "writeText", path: "/workspace/a.txt", text: "b", base: sha("a") }, own, { signal });
      expect(readFileSync(join(linked, "a.txt"), "utf8")).toBe("b");
    } finally { execFileSync("hdiutil", ["detach", "-force", at]); }
    const fat = join(base, "fat.dmg"), there = join(disks, "fat");
    execFileSync("hdiutil", ["create", "-size", "40m", "-fs", "ExFAT", "-volname", "FAT", fat]); mkdirSync(there); execFileSync("hdiutil", ["attach", "-nobrowse", "-mountpoint", there, fat]);
    try {
      mkdirSync(join(there, "work")); writeFileSync(join(there, "work", "a.txt"), "a");
      console.log("ExFAT:", JSON.stringify(mayLink(join(there, "work"), [], system)), await carryOut({ do: "readText", path: "/workspace/a.txt" }, { held: held(), host: realpathSync.native(join(there, "work")) }, { signal }).then(JSON.stringify, (error: Error) => error.message));
      expect(mayLink(join(there, "work"), [], system).ok).toBe(false);
    } finally { execFileSync("hdiutil", ["detach", "-force", there]); rmSync(disks, { recursive: true, force: true }); }
  });
  it.runIf(system === "linux")("hold on a Linux disk that knows no case", async () => {
    const image = join(base, "disk"), at = join(base, "folded"); mkdirSync(at);
    execFileSync("sh", ["-c", `truncate -s 32M ${image} && mkfs.ext4 -q -O casefold ${image} && sudo mount -o loop ${image} ${at} && sudo chown $(id -u) ${at} && mkdir ${at}/work && chattr +F ${at}/work`]);
    try {
      const linked = join(at, "work"), own = { held: held({ mode: "auto-run" }), host: linked };
      mkdirSync(join(linked, ".git")); writeFileSync(join(linked, ".env"), "zebra");
      for (const [path, name] of [[".ENV", "case"], [".e\u200dnv", "a joiner"], [".e\u034fnv", "a grapheme joiner"], [".e\u00adnv", "a soft hyphen"], [".\uff45nv", "full width"]] as const) {
        const taken = existsSync(join(linked, path)); console.log(`ext4 casefold takes .env by ${name}: ${taken}`);
        expect(verdict({ do: "readText", path: `/workspace/${path}` }, held(), "auto-run"), name).toBe("ask");
      }
      for (const path of [".g\u034fit/config", ".GIT/config"]) await expect(carryOut({ do: "writeText", path: `/workspace/${path}`, text: "x", base: null }, own, { signal })).rejects.toMatchObject({ problem: "refused" });
      expect(readdirSync(join(linked, ".git"))).toEqual([]);
    } finally { execFileSync("sudo", ["umount", at]); }
  });
});

describe("through the holder", () => {
  const server = makeIdentity(), identity = makeIdentity(), holders: Holder[] = [];
  afterEach(async () => { for (const each of holders.splice(0)) await each.close(); });
  type Asking = Extract<FromHolder, { type: "asking" }>;
  async function start(own: OwnFolder[], more: Partial<HolderOptions> = {}) {
    const lines: string[] = [], [a, b] = wires(); const ready: FrameWire[] = [a];
    const holder = new Holder({ wire: async () => ready.shift() ?? await new Promise<never>(() => {}), kind: "desktop", identity, server: { key: server.key, address: "http://s" }, folders: () => own, engine: {} as HolderOptions["engine"], dataDir: join(base, "data"), abilities: [], platform: "t", appVersion: "1", log: (line) => lines.push(line), ...more });
    holders.push(holder); void holder.run();
    const side = await new Side(b).greet(server); await expect.poll(() => holder.connected).toBe(true);
    let n = 0;
    const call = async (what: object, extra: object = {}) => { const mine = ++n; side.call(mine, what, { conversationId: "c1", ...extra }); await expect.poll(() => side.results(mine)[0], { timeout: 10_000 }).toBeTruthy(); return side.results(mine)[0]; };
    const asking = async (count: number) => { const all = () => side.got.filter((m): m is Asking => m.type === "asking"); await expect.poll(() => all().length).toBe(count); return all()[count - 1] as Asking; };
    return { side, call, asking, lines, next: () => ++n };
  }
  const deny = async () => ({ allow: false, feedback: "" }), agree = async () => ({ allow: true, feedback: "" });
  it("asks before reading a file with secrets, in every mode, and sends it only after a yes", async () => {
    put(".env", "zebra"); const asked: Question[] = [];
    const own = [{ held: held({ mode: "auto-run" }), host: root }];
    const { call, side } = await start(own, { ask: async (question) => { asked.push(question); return deny(); } });
    for (const what of [{ do: "readText", path: "/workspace/.env" }, { do: "readBytes", path: "/workspace/.ENV", limit: 10 }, { do: "search", mode: "content", pattern: "z", limit: 5, path: "/workspace/.env" }]) expect(await call(what)).toMatchObject({ ok: false, problem: "refused", message: "The person did not allow this." });
    expect(asked.map(({ why, title, answerable }) => [why, title, answerable])).toEqual(Array(3).fill(["secret", "This file often holds passwords or keys. Send it to your server?", false]));
    // The server's word counts for nothing here, because this question is not answerable from the web.
    expect(JSON.stringify(side.got)).not.toContain("zebra");
    expect(await call({ do: "readText", path: "/workspace/.env" }, { conversationId: null })).toMatchObject({ problem: "refused" });
    expect(asked.length).toBe(3);
  });
  it("sends bytes in a stream, and what is listed", async () => {
    const big = Buffer.alloc(700_000, "x\0y"); writeFileSync(join(root, "big"), big);
    const { call, side } = await start([{ held: held(), host: root }]);
    const result = await call({ do: "readBytes", path: "/workspace/big", limit: 1_000_000 });
    const { stream, bytes } = (result as { value: { stream: number; bytes: number } }).value;
    expect(bytes).toBe(700_000); await expect.poll(() => side.data.get(stream)?.length).toBe(700_000); expect(side.data.get(stream)?.equals(big)).toBe(true);
    expect(await call({ do: "list", path: "/workspace" }, { conversationId: null })).toMatchObject({ ok: true });
    expect(side.got.find((m) => m.type === "here")).toMatchObject({ folders: [{ instructionFiles: [], mode: windows ? "plan" : "accept-edits" }] });
  });
  it("refuses what is no call for a linked folder, and writes it down", async () => {
    put("a.txt", "a"); const own = [{ held: held({ mode: "auto-run" }), host: root }];
    const { call, lines } = await start(own); const before = readdirSync(root);
    expect(await call({ do: "dance", path: "/workspace/a.txt" })).toMatchObject({ problem: "unknown" });
    expect(await call({ do: "writeText", path: "/workspace/../x", text: "x", base: null })).toMatchObject({ problem: "invalid" });
    expect(await call({ do: "mirror.clear" })).toMatchObject({ problem: "refused" });
    expect(await call({ do: "run", command: "id", environment: {}, timeoutMs: 1000, hosts: [], files: null })).toMatchObject({ problem: "refused" });
    expect(await call({ do: "writeText", path: "/workspace/b", text: "x", base: null }, { mode: "plan" })).toMatchObject({ problem: "refused" });
    expect(await call({ do: "writeText", path: "/workspace/b", text: "x", base: null }, { conversationId: null })).toMatchObject({ problem: "refused" });
    expect(await call({ do: "readText", path: "/workspace/a.txt" }, { folderId: "gone" })).toMatchObject({ problem: "not-found" });
    (own[0] as OwnFolder).held.paused = true;
    expect(await call({ do: "readText", path: "/workspace/a.txt" })).toMatchObject({ problem: "paused" });
    expect(readdirSync(root)).toEqual(before);
    console.log(lines.join("\n")); expect(lines.filter((line) => line.startsWith("Refused")).length).toBeGreaterThanOrEqual(5);
  });
  it.skipIf(windows)("asks with the exact change, and does what was allowed and nothing else", async () => {
    put("a.txt", "one\n"); put("b.txt", "b"); const own = [{ held: held({ mode: "ask" }), host: root }];
    const { side, asking, next, call } = await start(own);
    const write = (text: string) => ({ do: "writeText", path: "/workspace/a.txt", text, base: sha("one\n") });
    const send = (what: object, more: object = {}) => { const n = next(); side.call(n, what, { conversationId: "c1", ...more }); return n; };
    const answer = (n: number, { hash }: Asking, allow = true) => side.channel.send({ type: "answer", folderId: "f1", n, hash, allow, feedback: "" });
    const first = send(write("two\n")); const question = await asking(1);
    expect(question).toMatchObject({ why: "mode", title: "Change a.txt?", subjectKind: "diff", answerable: true }); expect(question.subject).toContain("-one\n+two");
    side.channel.send({ type: "answer", folderId: "f1", n: first, hash: "0".repeat(64), allow: true, feedback: "" });
    await new Promise((done) => { setTimeout(done, 100); }); expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\n");
    // The person saves the file while the question is open.
    put("a.txt", "mine\n"); answer(first, question); await expect.poll(() => side.results(first)[0]).toMatchObject({ problem: "changed" }); expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("mine\n");
    expect(await call(write("three\n"))).toMatchObject({ problem: "changed" });
    // The folder becomes stricter, is paused, or goes while the question is open.
    for (const [change, back, problem] of [[() => { (own[0] as OwnFolder).held.mode = "plan"; }, () => { (own[0] as OwnFolder).held.mode = "ask"; }, "refused"], [() => { (own[0] as OwnFolder).held.paused = true; }, () => { (own[0] as OwnFolder).held.paused = false; }, "paused"], [() => { own[0] = { held: held({ id: "f2" }), host: root }; }, () => { own[0] = { held: held({ mode: "ask" }), host: root }; }, "not-found"]] as const) {
      const count = side.got.filter((m) => m.type === "asking").length; const n = send({ do: "makeFolder", path: "/workspace/new" }); const asked = await asking(count + 1);
      change(); answer(n, asked); await expect.poll(() => side.results(n)[0]).toMatchObject({ problem }); back(); expect(existsSync(join(root, "new"))).toBe(false);
    }
    expect(await call({ do: "writeText", path: "/workspace/long", text: "x\n".repeat(150_000), base: null })).toMatchObject({ problem: "refused", message: "This is too long to be shown to the person who has to allow it. Do it in smaller steps." });
  });
  it.skipIf(windows)("asks before deleting and before changing a file with secrets, also in accept-edits, and shows no old secret", async () => {
    put("a.txt", "a"); put(".env", "zebra"); const asked: Question[] = [];
    const { call, side } = await start([{ held: held({ mode: "auto-run" }), host: root }], { ask: async (question) => { asked.push(question); return asked.length > 3 ? agree() : deny(); } });
    const calls = [{ do: "remove", path: "/workspace/a.txt", base: sha("a") }, { do: "writeText", path: "/workspace/.env", text: "new", base: sha("zebra") }, { do: "move", path: "/workspace/.env", to: "/workspace/notes.txt", base: sha("zebra") }];
    for (const what of calls) expect(await call(what)).toMatchObject({ problem: "refused" });
    expect(asked.map(({ why, answerable }) => [why, answerable])).toEqual([["delete", false], ["secret", false], ["secret", false]]);
    expect([JSON.stringify(side.got).includes("zebra"), readdirSync(root).sort()]).toEqual([false, [".env", "a.txt"]]);
    expect(await call(calls[0] as object)).toMatchObject({ ok: true, value: null }); expect(await call(calls[1] as object)).toMatchObject({ ok: true, value: { created: false } });
    expect(await call({ do: "writeText", path: "/workspace/free.txt", text: "x", base: null })).toMatchObject({ ok: true, value: { created: true } });
    expect([asked.length, readdirSync(root).sort(), readFileSync(join(root, ".env"), "utf8")]).toEqual([5, [".env", "free.txt"], "new"]);
  });
  it("lets no call for an MCP server or for a copy reach a linked folder, in no mode, with neither a question nor the folder's process seeing it", async () => {
    put("a.txt", "a"); const saw: string[] = [], hash = sha("x");
    const program = { start: () => { saw.push("start"); throw new Error("started"); }, install: () => { saw.push("install"); throw new Error("installed"); } } as unknown as HolderOptions["programs"];
    const calls = [{ do: "program.install", from: "npm", name: "x" }, { do: "program.start", command: ["x"], environment: {}, hosts: [] }, { do: "program.stop" }, ...["workspace", "attachments", "skills", "spill", "bundle"].map((place) => ({ do: "mirror.offer", place, root: hash })), { do: "mirror.objects", stream: 1, count: 1 }, { do: "mirror.result", of: 1, from: 0 }, { do: "mirror.clear" }, { do: "terminal.open", id: "t", hosts: [], cols: 80, rows: 24 }];
    for (const kind of ["desktop", "runner"] as const) for (const mode of ["plan", "ask", "accept-edits", "auto-run"] as const) {
      const { call, side } = await start([{ held: held({ mode }), host: root }], { kind, dataDir: join(base, `${kind}-${mode}`), programs: program, ask: async () => { saw.push("asked"); return agree(); }, carry: async (_, { do: what }) => { saw.push(what); return null; } });
      for (const what of calls) for (const conversationId of ["c1", null]) {
        const result = await call(what, { mode, conversationId });
        expect(result, `${kind} ${mode} ${what.do}`).toMatchObject({ ok: false, problem: what.do.startsWith("program.") || what.do === "terminal.open" ? "unknown" : "refused" });
      }
      expect(side.got.filter((m) => m.type === "asking")).toEqual([]);
    }
    expect([saw, readdirSync(root), readFileSync(join(root, "a.txt"), "utf8")]).toEqual([[], ["a.txt"], "a"]);
  });
  it.skipIf(windows)("answers a wrong base and a missing file as the server expects it, with and without a question", async () => {
    for (const mode of ["ask", "auto-run"] as const) {
      put("a.txt", "a"); const { call } = await start([{ held: held({ mode }), host: root }], { dataDir: join(base, `answers-${mode}`), ask: agree });
      const old = sha("other"), a = "/workspace/a.txt", none = "/workspace/none.txt";
      expect(await call({ do: "hash", path: a })).toMatchObject({ ok: true, value: sha("a") }); expect(await call({ do: "hash", path: none })).toMatchObject({ ok: true, value: null }); expect(await call({ do: "hash", path: "/workspace/no/none.txt" })).toMatchObject({ ok: true, value: null });
      for (const what of [{ do: "writeText", path: a, text: "x", base: old }, { do: "writeText", path: a, text: "x", base: null }, { do: "move", path: a, to: none, base: old }, { do: "remove", path: a, base: old }]) expect(await call(what), `${mode} ${what.do}`).toMatchObject({ ok: false, problem: "changed" });
      for (const what of [{ do: "move", path: none, to: "/workspace/b", base: old }, { do: "remove", path: none, base: old }, { do: "readText", path: none }]) expect(await call(what), `${mode} ${what.do} none`).toMatchObject({ ok: false, problem: "not-found", message: `${none} does not exist.` });
      expect(readdirSync(root)).toEqual(["a.txt"]);
      expect(await call({ do: "writeText", path: a, text: "b", base: sha("a") })).toMatchObject({ ok: true, value: { created: false } });
      expect(await call({ do: "move", path: a, to: "/workspace/sub/c.txt", base: sha("b") })).toMatchObject({ ok: true }); expect(await call({ do: "remove", path: "/workspace/sub/c.txt", base: sha("b") })).toMatchObject({ ok: true });
      rmSync(join(root, "sub"), { recursive: true });
    }
  });
  it("hands calls to the process of the folder where there is one", async () => {
    put("a.txt", "a"); const got: string[] = [];
    const { call } = await start([{ held: held(), host: root }], { carry: async (id, what, { mode, signal: ends }) => { got.push(`${id} ${what.do} ${mode}`); return what.do === "readBytes" ? new Uint8Array([1, 2]) : carryOut(what, { held: held(), host: root }, { signal: ends }); } });
    expect(await call({ do: "readText", path: "/workspace/a.txt" }, { mode: "ask" })).toMatchObject({ ok: true, value: { text: "a" } });
    expect(await call({ do: "readBytes", path: "/workspace/a.txt", limit: 9 })).toMatchObject({ ok: true, value: { bytes: 2 } });
    expect(got).toEqual(["f1 readText ask", "f1 readBytes accept-edits"]);
  });
});
void linkSync;
