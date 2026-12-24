import type { EngineAsk, EngineStat } from "@newharness/protocol/engine";
import { describe, expect, it } from "vitest";
import { runShell } from "./shell.ts";
import { AskError, type Asks } from "./wire.ts";

type Entry = { folder: true } | { link: string } | { bytes: Uint8Array; executable?: boolean };
const text = (value: string): Entry => ({ bytes: new TextEncoder().encode(value) });
const limits = { timeMs: 30_000, outputBytes: 8 * 1024 * 1024, fileBytes: 200 * 1024 * 1024, steps: 100_000 };

/** The core as the shell sees it: it follows no link, puts nothing over something else, and makes the folders above a file. */
function made(files: Record<string, string | Entry> = {}, program: (ask: Extract<EngineAsk, { what: "program" }>) => { exitCode: number; output: string; errors: string } = () => ({ exitCode: 0, output: "", errors: "" })) {
  const all = new Map<string, Entry>([["/", { folder: true }], ["/workspace", { folder: true }], ["/tmp", { folder: true }]]);
  const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
  const put = (path: string, entry: Entry) => { for (let up = parent(path); !all.has(up); up = parent(up)) all.set(up, { folder: true }); all.set(path, entry); };
  for (const [path, entry] of Object.entries(files)) put(path, typeof entry === "string" ? text(entry) : entry);
  const asked: EngineAsk[] = [];
  const numbers = new Map<Entry, number>();
  const numberOf = (entry: Entry) => { if (!numbers.has(entry)) numbers.set(entry, numbers.size + 1); return numbers.get(entry) as number; };
  const stat = (entry: Entry): EngineStat => ({ kind: "folder" in entry ? "folder" : "link" in entry ? "link" : "file", bytes: "bytes" in entry ? entry.bytes.length : 0, modifiedMs: 0, changedMs: 0, inode: numberOf(entry), executable: "bytes" in entry && entry.executable === true });
  const below = (path: string) => [...all.keys()].filter((each) => each.startsWith(`${path === "/" ? "" : path}/`) && each !== path && each !== "/");
  const none = new Uint8Array();
  const answer = (ask: EngineAsk, bytes = none): { value: unknown; bytes: Uint8Array } => {
    asked.push(ask);
    if (ask.what === "program") return { value: program(ask), bytes: none };
    if (ask.what === "package") throw new AskError("EINVAL");
    const { path } = ask;
    for (let up = parent(path); up !== "/"; up = parent(up)) { const over = all.get(up); if (over && !("folder" in over)) throw new AskError("ENOTDIR"); }
    const entry = all.get(path);
    if (ask.what !== "stat" && ask.what !== "list" && ask.what !== "read" && ask.what !== "readlink" && path.includes("/.git/hooks")) throw new AskError("EACCES", ".git/hooks/x is protected and cannot be changed.");
    if (ask.what === "stat") return { value: entry ? stat(entry) : null, bytes: none };
    if (ask.what === "write") { if (entry && !("bytes" in entry)) throw new AskError("EINVAL"); put(path, { bytes: bytes.slice(), executable: ask.executable ?? (entry && "bytes" in entry ? entry.executable : false) ?? false }); return { value: { created: !entry }, bytes: none }; }
    if (ask.what === "mkdir") { put(path, { folder: true }); return { value: null, bytes: none }; }
    if (ask.what === "link") { if (entry) throw new AskError("EEXIST"); put(path, { link: ask.to as string }); return { value: null, bytes: none }; }
    if (!entry) throw new AskError("ENOENT");
    if (ask.what === "list") return { value: below(path).filter((each) => parent(each) === path).map((each) => ({ name: each.slice(each.lastIndexOf("/") + 1), ...stat(all.get(each) as Entry) })), bytes: none };
    if (ask.what === "read") return { value: null, bytes: "bytes" in entry ? entry.bytes.subarray(ask.from ?? 0, (ask.from ?? 0) + (ask.length ?? 0)) : none };
    if (ask.what === "readlink") return { value: (entry as { link: string }).link, bytes: none };
    if (ask.what === "mode") { (entry as { executable: boolean }).executable = ask.executable === true; return { value: null, bytes: none }; }
    if (ask.what === "remove") { const inner = below(path); if (inner.length && !ask.everything) throw new AskError("ENOTEMPTY"); for (const each of [path, ...inner]) all.delete(each); return { value: null, bytes: none }; }
    const to = ask.to as string;
    if (all.has(to)) throw new AskError("EEXIST");
    for (const each of [path, ...below(path)]) { all.set(to + each.slice(path.length), all.get(each) as Entry); all.delete(each); }
    return { value: null, bytes: none };
  };
  const run = (command: string, more: Partial<Parameters<typeof runShell>[0]> = {}) => runShell({ command, folder: "/workspace", environment: { HOME: "/tmp" }, limits, ...more }, answer as Asks);
  const read = (path: string) => { const entry = all.get(path); return entry && "bytes" in entry ? new TextDecoder().decode(entry.bytes) : entry; };
  return { run, read, all, asked, prints: async (command: string) => (await run(command)).output };
}

describe("commands", () => {
  it("are joined by pipes and write files", async () => {
    const { run, read } = made();
    expect(await run("printf 'b\\na\\n' | sort > x && cat x")).toMatchObject({ type: "done", exitCode: 0, output: "a\nb\n" });
    expect(read("/workspace/x")).toBe("a\nb\n");
  });
  it("can be put in a loop", async () => expect((await made().prints("for i in 1 2 3; do echo $i; done | wc -l")).trim()).toBe("3"));
  it("wait without the clock of the system, which cannot wake them once nothing can be opened", async () => {
    const { prints } = made();
    let woken = false;
    const timer = setTimeout(() => { woken = true; }, 0);
    expect(await prints("sleep 0.2; echo slept; echo abc | gzip | gunzip")).toBe("slept\nabc\n");
    expect(woken).toBe(false);
    clearTimeout(timer);
  });
  it("that are not there say what is", async () => {
    const { run } = made();
    expect((await run("yq . x")).output).toContain("yq: not available here. This server");
    const sentence = (name: string) => `${name}: not available here. This server runs commands in a small built-in shell: only shell text commands and python3.`;
    expect(await run("npm test")).toMatchObject({ exitCode: 127, output: `${sentence("npm")}\n` });
    expect((await run("echo one; node -v; curl http://example.com; pip install x")).output).toBe(`one\n${["node", "curl", "pip"].map((name) => `${sentence(name)}\n`).join("")}`);
  });
  it("without an end stop after 100,000 rounds", async () => {
    for (const command of ["while true; do :; done", "awk 'BEGIN { while (1) x++ }'", "f() { f; }; while true; do echo x > /dev/null; done"]) {
      const { exitCode, output } = await made().run(command);
      expect(exitCode, command).not.toBe(0);
      expect(output, command).toContain("[Stopped: more than 100,000 commands or rounds of a loop. Use python3 for this.]");
    }
  });
  it("leave the folder and the variables behind", async () => {
    const done = await made({ "/workspace/a/b": "" }).run("cd a; export X=1", { environment: { HOME: "/tmp", KEPT: "yes" } });
    expect(done).toMatchObject({ folder: "/workspace/a", environment: { HOME: "/tmp", KEPT: "yes", X: "1" } });
    expect(Object.keys(done.environment).sort()).toEqual(["HOME", "KEPT", "X"]);
  });
  it("show errors after what they printed, and never send them through a pipe", async () => {
    const { run } = made();
    expect((await run("echo one; ls nothing; echo two")).output).toBe("one\ntwo\nls: nothing: No such file or directory\n");
    expect((await run("printf one; ls nothing")).output).toBe("one\nls: nothing: No such file or directory\n");
    expect((await run("ls nothing | wc -l")).output).toMatch(/^\s*0\nls: nothing/);
    expect(await run("echo 'x")).toMatchObject({ exitCode: 2, output: expect.stringContaining("1:") as string });
    expect((await run("exit 3")).exitCode).toBe(3);
  });
  it("cannot reach anything but what the core gives", async () => {
    const { run, asked } = made();
    expect((await run("cat /etc/passwd")).output).toContain("No such file");
    expect((await run("cat /proc/self/environ /dev/tcp/127.0.0.1/80; echo $PPID")).output).toContain("No such file");
    expect(asked.some((ask) => "path" in ask && ask.path === "/etc/passwd")).toBe(true);
  });
  it("print at most what is kept", async () => {
    const { output } = await made({ "/workspace/large": "é".repeat(3 * 1024 * 1024) }).run("cat large", { limits: { ...limits, outputBytes: 1024 * 1024 } });
    expect(new TextEncoder().encode(output).length).toBeLessThan(1024 * 1024 + 100);
    expect(output).toMatch(/^é+\n\[Output stopped being recorded after 1 MB\]$/);
  });
});

describe("programs", () => {
  it("are asked for, with their arguments, folder and variables", async () => {
    const { run, asked } = made({ "/workspace/a/b": "" }, () => ({ exitCode: 0, output: "1\n", errors: "" }));
    expect((await run("cd a; export X=1; python3 -c 'print(1)' 'two words'")).output).toBe("1\n");
    expect(asked.filter((ask) => ask.what === "program")).toEqual([{ type: "ask", what: "program", name: "python3", args: ["-c", "print(1)", "two words"], stdin: "", folder: "/workspace/a", environment: expect.objectContaining({ X: "1", HOME: "/tmp" }) as unknown }]);
  });
  it("take and give bytes as they are, and stand in a pipe", async () => {
    const { run, all, asked } = made({ "/workspace/in": { bytes: new Uint8Array([0, 200, 255]) } }, ({ stdin }) => ({ exitCode: 4, output: stdin, errors: "\u00c3\u00a9rror\n" }));
    expect(await run("cat in | python3 x.py > out; echo $?")).toMatchObject({ output: "4\n\u00e9rror\n" });
    expect(all.get("/workspace/out")).toMatchObject({ bytes: new Uint8Array([0, 200, 255]) });
    expect(asked.find((ask) => ask.what === "program")).toMatchObject({ stdin: "\u0000\u00c8\u00ff" });
  });
  it("that the core refuses give its sentence", async () => {
    const { run } = made({}, () => { throw new AskError("EINVAL", "No."); });
    expect(await run("zip -r a.zip .")).toMatchObject({ exitCode: 126, output: "No.\n" });
  });
});

describe("files", () => {
  it("are found by patterns, copied, moved over each other and removed", async () => {
    const { run, read, all } = made({ "/workspace/a.txt": "a", "/workspace/b.txt": "b", "/workspace/d/e/f.txt": "f" });
    expect((await run("ls *.txt; find . -name 'f*'; cp -r d g; mv a.txt b.txt; cat b.txt g/e/f.txt; rm -r d; ls")).output).toBe("a.txt\nb.txt\n./d/e/f.txt\nafb.txt\ng\n");
    expect(read("/workspace/b.txt")).toBe("a");
    expect([...all.keys()].filter((path) => path.includes("moving"))).toEqual([]);
    expect((await run("mv b.txt /tmp/c.txt && cat /tmp/c.txt; rm g; rm -f nothing; mkdir g; rmdir g")).output).toMatch(/^a\nrm: cannot remove 'g'.*\nmkdir:.*File exists\nrmdir:.*not empty\n$/i);
  });
  it("keep whether they can be run", async () => {
    const { run, all } = made();
    expect((await run("echo 'echo in $1' > s.sh; ./s.sh x; chmod +x s.sh; ./s.sh x; cp s.sh t.sh; ./t.sh y; bash s.sh z")).output).toBe("in x\nin y\nin z\nbash: ./s.sh: Permission denied\n");
    expect(all.get("/workspace/t.sh")).toMatchObject({ executable: true });
  });
  it("are appended to, and a folder that is missing is not made", async () => {
    const { run, read } = made({ "/workspace/a": "1\n" });
    expect((await run("echo 2 >> a; echo x > no/b; echo x | tee no/c; mkdir no/d; mkdir -p yes/e")).output.split("\n").filter((line) => /No such/i.test(line))).toHaveLength(3);
    expect(read("/workspace/a")).toBe("1\n2\n");
    expect(read("/workspace/no")).toBeUndefined();
    expect(read("/workspace/yes/e")).toEqual({ folder: true });
  });
  it("behind a link are asked for by where it leads, and a link out of the folders leads nowhere", async () => {
    const { run, read, asked } = made({ "/workspace/d/a": "a\n", "/workspace/l": { link: "d" }, "/workspace/m": { link: "l/a" }, "/workspace/out": { link: "/etc/passwd" }, "/workspace/round": { link: "round" } });
    expect((await run("cat l/a m; echo b > m; readlink m; ls -d l; rm m; cat d/a")).output).toBe("a\na\nl/a\nl\nb\n");
    expect(read("/workspace/d/a")).toBe("b\n");
    expect(read("/workspace/m")).toBeUndefined();
    expect((await run("cat out")).output).toContain("No such file");
    expect((await run("cat round")).exitCode).toBe(1);
    expect(asked.some((ask) => ask.what === "read" && ask.path.startsWith("/etc"))).toBe(false);
    expect((await run("ln -s d/a new; cat new; ln -s d/a new")).output).toMatch(/^b\nln: .*File exists\n$/);
  });
  it("that are refused show why, also where a command swallows it", async () => {
    const { run } = made({ "/workspace/.git/HEAD": "" });
    const sentence = "[.git/hooks/x is protected and cannot be changed.]\n";
    expect((await run("echo x > .git/hooks/x")).output).not.toContain(sentence);
    expect((await run("mkdir -p .git/hooks 2>/dev/null; echo done")).output).toBe(`done\n${sentence}`);
  });
  it("above the largest size are not read or written", async () => {
    const small = { limits: { ...limits, fileBytes: 10 } };
    const { run, read } = made({ "/workspace/large": "12345678901" });
    expect((await run("cat large", small)).exitCode).toBe(1);
    expect(await run("echo 12345678901 > new", small)).toMatchObject({ exitCode: 1, output: expect.stringContaining("file too large") as string });
    expect(read("/workspace/new")).not.toBe("12345678901\n");
  });
  it("larger than one part are read in parts", async () => {
    const { run, asked } = made({ "/workspace/large": { bytes: new Uint8Array(20 * 1024 * 1024).fill(97) } });
    expect((await run("wc -c < large")).output.trim()).toBe(String(20 * 1024 * 1024));
    expect(asked.filter((ask) => ask.what === "read").length).toBeGreaterThanOrEqual(3);
  });
});
