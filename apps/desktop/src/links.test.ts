// TEMPORARY: taken out again.
import { execFileSync } from "node:child_process";
import { appendFileSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { type Given, Inbox, readGiven, readWords } from "./inbox.ts";
import { type Link, readLink } from "./links.ts";
import { type ChosenFile, largestFile, lookAt, readChosen } from "./opened-files.ts";

const compose = (text: string): Link | null => readLink(`newharness://new?text=${encodeURIComponent(text)}`);
const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });

describe("links", () => {
  test("the three good ones", () => {
    expect(readLink("newharness://conversation/k3v9q2xa")).toEqual({ open: "k3v9q2xa" });
    expect(readLink("NewHarness://conversation/k3v9q2xa/")).toEqual({ open: "k3v9q2xa" });
    expect(readLink("newharness://new?text=Hello+there%21")).toEqual({ compose: "Hello there!" });
    expect(readLink("newharness://new/?text=a%2Bb")).toEqual({ compose: "a+b" });
    expect(readLink("newharness://connect?join=nhj1.abc_-9")).toEqual({ connect: "nhj1.abc_-9" });
    expect(compose("x".repeat(4000))).toEqual({ compose: "x".repeat(4000) });
    expect(compose("語".repeat(4000))).toEqual({ compose: "語".repeat(4000) });
  });
  test.each([
    `newharness://new?text=${"x".repeat(4001)}`, `newharness://new?text=${"%78".repeat(4001)}`, `newharness://new?text=${"x".repeat(5_000_000)}`,
    "newharness://conversation/../../x", "newharness://conversation/..%2F..%2Fx", "newharness://conversation/", "newharness://conversation", `newharness://conversation/${"a".repeat(65)}`, "newharness://conversation/a/b", "newharness://conversation/a?send=1", "newharness://conversation/a#/settings/users", "newharness://conversation/%61",
    "newharness://connect", "newharness://connect?", "newharness://connect?join=", "newharness://connect?join=x", "newharness://connect?join=nhj1.a&yes=1", "newharness://connect?join=nhj1.a&join=nhj1.b", `newharness://connect?join=nhj1.${"a".repeat(2000)}`, "newharness://connect?server=http://evil.example", "newharness://connect?join=nhj1.a%00",
    "newharness://settings", "newharness://evil.example/new?text=x", "newharness://new@evil.example?text=x", "newharness://new:80?text=x", "newharness://send?text=x",
    "NEWHARNESS://NEW?TEXT=X", "newharness://NEW?text=x", "newharness://new?TEXT=x",
    "newharness://new?text=a&send=true", "newharness://new?text=a&text=b", "newharness://new?send=true&text=a", "newharness://new?text=a;send=1#go".replace(";", "&"), "newharness://new?text=", "newharness://new?text=%20%0A", "newharness://new?text=%E2%80%8B", "newharness://new?text=%", "newharness://new?text=%ff%fe", "newharness://new?text=%C0%AE",
    "newharness://new?text=a\nb", "newharness://new?te\nxt=a", " newharness://new?text=a", "newharness://new?text=a\n", "newharness://new?text=a b", "newharness://new?text=a\u0000", "newharness://new?text=a\u202Eb",
    "newharness:new?text=a", "newharness:/new?text=a", "newharness:///new?text=a", "newharness-window://own/question.html", "https://new?text=a", "file:///etc/passwd", "javascript:alert(1)", "newharness://file?path=/etc/passwd", "newharness://new?file=/etc/passwd", "newharness://folders/link?path=/", "",
  ])("null for %.60s", (link) => { expect(readLink(link)).toBeNull(); });
  test("a line end and what cannot be seen", () => {
    expect(compose("one\r\ntwo\rthree\u2028four")).toEqual({ compose: "one\ntwo\nthree\nfour" });
    expect(compose("a\u202Eb\u200Bc\u0000d\u{E0041}e\uFEFFf\u00A0g")).toEqual({ compose: "abcdef g" });
    expect(compose(`seen${"\n".repeat(1000)}hidden`)).toEqual({ compose: "seen\n\n\nhidden" });
    expect(compose(`seen${" ".repeat(3000)}hidden`)).toEqual({ compose: "seen hidden" });
    expect(compose(`a${"\u0301".repeat(3000)}`)).toEqual({ compose: `a${"\u0301".repeat(4)}` });
    expect(compose("<img src=x onerror=alert(1)> [x](javascript:1)")).toEqual({ compose: "<img src=x onerror=alert(1)> [x](javascript:1)" });
  });
});

const folder = mkdtempSync(join(tmpdir(), "nh-opened-"));
let count = 0;
const file = (content = "content"): string => { const path = join(folder, `file-${count++}.txt`); writeFileSync(path, content); return path; };
const noteOf = async (path: string) => { const seen = await lookAt(path); return "note" in seen ? seen.note : "taken"; };

describe("files", () => {
  test("a regular one, once and whole", async () => {
    const path = file("ünicode"), seen = await lookAt(path) as ChosenFile;
    expect(seen).toMatchObject({ name: path.split("/").at(-1), size: 8 });
    expect(await readChosen(seen)).toEqual({ bytes: new Uint8Array(Buffer.from("ünicode")) });
    const other = join(folder, "hard"); linkSync(path, other);
    expect(await noteOf(other)).toBe("taken");
  });
  test("no folder, link, pipe or device, and nothing that is too large", async () => {
    const link = join(folder, "report.pdf"), pipe = join(folder, "pipe"), lost = join(folder, "lost"), large = file();
    symlinkSync(file("secret"), link); symlinkSync("/nowhere", lost);
    execFileSync("mkfifo", [pipe]);
    truncateSync(large, largestFile + 1);
    expect([await noteOf(folder), await noteOf(link), await noteOf(lost), await noteOf(pipe), await noteOf("/dev/zero"), await noteOf("/dev/tty"), await noteOf(large), await noteOf(join(folder, "none")), await noteOf(`${folder}/a\0b`)]).toEqual(["folder", "not-a-file", "not-a-file", "not-a-file", "not-a-file", "not-a-file", "too-large", "unreadable", "unreadable"]);
    truncateSync(large, largestFile);
    expect(await noteOf(large)).toBe("taken");
  });
  test("nothing when it is another one by now", async () => {
    const swaps: Record<string, (path: string) => void> = {
      "a link": (path) => { rmSync(path); symlinkSync(file("secret"), path); }, "a pipe": (path) => { rmSync(path); execFileSync("mkfifo", [path]); }, "a folder": (path) => { rmSync(path); mkdirSync(path); },
      "another file": (path) => renameSync(file("CONTENT"), path), grown: (path) => appendFileSync(path, "more"), smaller: (path) => truncateSync(path, 2), touched: (path) => utimesSync(path, 1, 1),
    };
    for (const [name, swap] of Object.entries(swaps)) {
      const path = file(), seen = await lookAt(path) as ChosenFile;
      swap(path);
      expect(await readChosen(seen), name).toMatchObject({ note: "changed" });
    }
    const path = file(), seen = await lookAt(path) as ChosenFile;
    rmSync(path);
    expect(await readChosen(seen)).toMatchObject({ note: "unreadable" });
  });
  test("one that grows while it is read", async () => {
    const path = file(); truncateSync(path, 60_000_000);
    const seen = await lookAt(path) as ChosenFile, reading = readChosen(seen);
    const timer = setInterval(() => appendFileSync(path, "x"), 1);
    const read = await reading; clearInterval(timer);
    expect(read).toMatchObject({ note: "changed" });
  });
  test("a name that hides something", async () => {
    const path = join(folder, "in\u202Evoice\u200B\u202F1\n.txt"); writeFileSync(path, "x");
    expect(await lookAt(path)).toMatchObject({ name: "invoice 1.txt" });
  });
});

describe("the words of a start", () => {
  const link = "newharness://new?text=x";
  test("a link stands alone", () => {
    expect(readWords([link])).toEqual({ link });
    expect(readWords(["--", link])).toEqual({ link });
    for (const beside of ["--server=http://evil.example", "--remote-debugging-port=9222", "/etc/passwd", "file:///etc/passwd", "-r", "newharness://connect?join=nhj1.a"]) { expect(readWords([link, beside]), beside).toBeUndefined(); expect(readWords([beside, link]), beside).toBeUndefined(); }
  });
  test("files, and never a switch", () => {
    expect(readWords(["--server=http://evil.example", "--no-sandbox", "relative.txt", "../x", "http://evil.example", "/tmp/a b.txt", pathToFileURL("/tmp/ü#.txt").href, "file://evil.example/x", "FILE:///tmp/c", "--inspect"])).toEqual({ files: ["/tmp/a b.txt", "/tmp/ü#.txt", "/tmp/c"] });
    expect(readWords([])).toEqual({ files: [] });
  });
  test("what another start says is checked too", () => {
    for (const wrong of [undefined, null, 1, "x", [], {}, { files: "x" }, { files: [1] }, { files: ["relative"] }, { link: 1 }, { server: "http://evil.example" }]) expect(readGiven(wrong)).toBeUndefined();
    expect(readGiven({ files: ["/a"], server: "x" })).toEqual({ files: ["/a"] });
    expect(readGiven({ link, files: ["/a"] })).toEqual({ link });
  });
});

describe("the inbox", () => {
  const open = (connect: () => Promise<undefined> = async () => undefined) => {
    const inbox = new Inbox(), told = { tell: 0, show: 0, joins: [] as string[] };
    const start = () => inbox.open({ tell: () => { told.tell++; }, show: () => { told.show++; }, connect: (join) => { told.joins.push(join); return connect(); } });
    const all = async () => { const list = []; for (let next = await inbox.take(); next; next = await inbox.take()) list.push(next); return list; };
    return { inbox, told, start, all, add: (given: Given) => inbox.add(given) };
  };
  const text = (n: number) => ({ link: `newharness://new?text=text${n}` });
  test("many links leave one text, come to the front at most a few times, and are not heard while they go on", async () => {
    const { told, start, all, add } = open(); start();
    for (let i = 0; i < 1000; i++) add(text(i));
    await wait(300);
    expect(told).toMatchObject({ tell: 1, show: 1 });
    expect(await all()).toEqual([{ kind: "text", text: "text4" }]);
    add(text(1)); await wait(300);
    expect(await all()).toEqual([]);
  });
  test("bad links do nothing at all", async () => {
    const { told, start, all, add } = open(); start();
    for (const link of ["newharness://x", "newharness://conversation/../../x"]) add({ link });
    await wait(300);
    expect([told, await all()]).toEqual([{ tell: 0, show: 0, joins: [] }, []]);
  });
  test("a link that connects asks once, also before there is a window", async () => {
    let answer = (): void => undefined;
    const { told, start, add } = open(() => new Promise((done) => { answer = () => done(undefined); }));
    add({ link: "newharness://connect?join=nhj1.a" }); add({ link: "newharness://connect?join=nhj1.b" });
    start();
    add({ link: "newharness://connect?join=nhj1.c" });
    expect(told.joins).toEqual(["nhj1.b"]);
    answer(); await wait(10);
    add({ link: "newharness://connect?join=nhj1.d" });
    expect(told.joins).toEqual(["nhj1.b"]);
  });
  test("once it is emptied nothing is given, not even what is being read", async () => {
    const { inbox, start, all, add } = open(); start();
    const large = file(); truncateSync(large, 60_000_000);
    add({ files: [large, large] }); add(text(1));
    const first = inbox.take(); inbox.empty();
    expect([await first, await all()]).toEqual([null, []]);
    add(text(2)); expect(await all()).toEqual([{ kind: "text", text: "text2" }]);
  });
  test("what came first is kept until there is a window; limits on number, size and time", async () => {
    const { told, start, all, add } = open(), path = file();
    add({ files: Array.from({ length: 25 }, () => path) }); add(text(1));
    await wait(300); expect(told.tell).toBe(0);
    start(); await wait(300); expect(told.tell).toBe(1);
    const taken = await all();
    expect(taken.filter(({ kind }) => kind === "file")).toHaveLength(20);
    expect(taken.slice(20)).toEqual([{ kind: "note", note: "too-many" }, { kind: "text", text: "text1" }]);
    expect(JSON.stringify(taken)).not.toContain(folder);
    const large = file(); truncateSync(large, 60_000_000);
    add({ files: [large, large, path, folder] });
    expect((await all()).map((each) => (each.kind === "note" ? each.note : each.kind))).toEqual(["file", "too-large", "file", "folder"]);
    const now = vi.spyOn(performance, "now"); add({ files: [path] }); const at = performance.now(); now.mockReturnValue(at + 11 * 60_000);
    expect(await all()).toEqual([{ kind: "note", note: "late" }]);
    now.mockRestore();
  });
});
