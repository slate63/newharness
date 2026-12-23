import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Params, Result } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

vi.setConfig({ testTimeout: 60_000 });
const MB = 1024 * 1024;
const stillRuns = "A command is still running here. Stop it first.";
const byKey = "An API key cannot do this. Sign in with a browser.";
const actsLater = "This file can make programs run or change what the assistant is told.";
const taken = "There is already a file with that name.";

let server: TestServer;
let ada: TestClient;
let id: string;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());
beforeEach(async () => { ({ id } = await ada.call("workspaces.create", { name: "Work", kind: "scratch" })); server.model.script = () => ({ text: "Done." }); });
afterEach(() => { vi.restoreAllMocks(); });

const space = () => server.core.services.spaces.get(server.core.services.accounts.users().find((user) => user.username === "ada")?.id as string);
const at = (path: string) => join(server.core.services.workspaceManager.folder(space(), id), path);
const put = (path: string, content: string | Buffer = path) => { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), content); };
const text = (path: string) => readFileSync(at(path), "utf8");
const hashOf = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
const look = (path: string) => ada.call("workspaces.file", { id, path });
const save = (path: string, content: string, base: string | null, more: Partial<Params<"workspaces.saveFile">> = {}) => ada.call("workspaces.saveFile", { id, path, text: content, base, ...more });
const move = (from: string, to: string, more: Partial<Params<"workspaces.move">> = {}) => ada.call("workspaces.move", { id, from, to, ...more });
const remove = (path: string, more: Partial<Params<"workspaces.remove">> = {}) => ada.call("workspaces.remove", { id, path, ...more });
const history = (path: string) => ada.call("workspaces.fileHistory", { id, path });
const address = (path: string, more = "", workspace = id) => `/api/workspace-file?workspace=${workspace}&path=${encodeURIComponent(path)}${more}`;
const upload = async (path: string, body: string | Buffer, more = "", client = ada, headers: Record<string, string> = {}) => {
  const reply = await client.http("POST", address(path, more), body, headers);
  return { status: reply.status, body: JSON.parse(reply.body) as { act?: string; hash?: string; bytes?: number; problem?: string; reason?: string } };
};
const makeKey = async (access: "read" | "change") => ({ authorization: `Bearer ${(await ada.confirmed("apiKeys.create", { name: access, access })).key}` });
const withKey = async (headers: Record<string, string>, method: string, params: object) => {
  const reply = await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers, body: JSON.stringify({ params }) });
  return { status: reply.status, body: await reply.json() as { result?: unknown; error?: { message: string } } };
};
/** Sends so many bytes without holding them. With `stopAt` the sender goes away there. */
const sendLarge = (path: string, bytes: number, stopAt = bytes, each: (done: number) => void = () => {}) => new Promise<number>((resolve, reject) => {
  const sent = request({ host: "127.0.0.1", port: server.port, method: "POST", path: address(path), headers: { host: ada.host, origin: ada.origin, "x-nh-request": "1", cookie: ada.cookie, "content-length": bytes } }, (response) => { response.resume().on("end", () => resolve(response.statusCode ?? 0)); });
  sent.on("error", (error) => (stopAt < bytes ? resolve(0) : reject(error)));
  const part = Buffer.alloc(MB, "x");
  void (async () => {
    for (let done = 0; done < stopAt; done += part.length) {
      each(done);
      if (!sent.write(part.subarray(0, Math.min(part.length, stopAt - done)))) await new Promise<void>((next) => { const go = () => { sent.off("drain", go).off("close", go); next(); }; sent.on("drain", go).on("close", go); });
    }
    if (stopAt < bytes) sent.destroy(); else sent.end();
  })();
});

describe("saving a file", () => {
  it("answers with what is there when it is not the file the text began from", async () => {
    const first = await save("src/a.txt", "one\n", null);
    if (!first.saved) throw new Error(first.reason);
    expect(first).toEqual({ saved: true, act: expect.any(String), hash: hashOf("one\n"), bytes: 4 });
    expect(await save("/workspace/src/a.txt", "two\n", first.hash)).toMatchObject({ saved: true, hash: hashOf("two\n") });
    expect(await save("src/a.txt", "three\n", first.hash)).toEqual({ saved: false, reason: "changed", current: "two\n", hash: hashOf("two\n") });
    expect(await save("src/a.txt", "three\n", null)).toEqual({ saved: false, reason: "exists", current: "two\n", hash: hashOf("two\n") });
    expect(text("src/a.txt")).toBe("two\n");
    expect(await remove("src/a.txt")).toMatchObject({ removed: true });
    expect(await save("src/a.txt", "three\n", hashOf("two\n"))).toEqual({ saved: false, reason: "gone", current: null, hash: null });
    expect(existsSync(at("src/a.txt"))).toBe(false);
    expect((await history("src/a.txt")).map(({ what, by }) => [what, by])).toEqual([["removed", "person"], ["changed", "person"], ["made", "person"]]);
  });
  it("shows nothing of a file that became something else than text", async () => {
    put("a.txt", Buffer.from([1, 0, 2]));
    expect(await save("a.txt", "x", hashOf("before"))).toEqual({ saved: false, reason: "changed", current: null, hash: hashOf(Buffer.from([1, 0, 2])) });
  });
  it("keeps the line ends and the byte order mark", async () => {
    for (const [before, sent, after] of [
      ["a\r\nb\r\n", "a\nc\n", "a\r\nc\r\n"], ["a\r\nb\r\n", "a\r\nc\r\n", "a\r\nc\r\n"], ["\uFEFFa\n", "b\n", "\uFEFFb\n"], ["\uFEFFa\n", "\uFEFFb\n", "\uFEFFb\n"],
      ["a\r\nb\r\nc\n", "a\nb\nd\n", "a\r\nb\r\nd\r\n"], ["a\nb\nc\r\n", "a\nb\nd\r\n", "a\nb\nd\n"],
    ] as const) {
      put("a.txt", before);
      expect(await save("a.txt", sent, hashOf(before))).toMatchObject({ saved: true, hash: hashOf(after) });
      expect(text("a.txt")).toBe(after);
    }
  });
  it("is refused for what cannot be edited, also when its hash is known", async () => {
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    for (const [content, why] of [[latin, "This file is not UTF-8 text. You can view and download it, not edit it."], [Buffer.from([0, 1]), "This file is not text. You can download it."], ["x".repeat(1_000_001), "This file is too long to edit here. You can view and download it."]] as const) {
      put("a.txt", content);
      await expect(save("a.txt", "x", hashOf(content as Buffer))).rejects.toThrow(why);
      expect(readFileSync(at("a.txt"))).toEqual(Buffer.from(content as string));
    }
  });
});

describe("what a file is said to be", () => {
  it("names kind, line ends, and why it cannot be edited", async () => {
    put("a.txt", "\uFEFFa\r\nb\n");
    expect(await look("a.txt")).toEqual({ text: "\uFEFFa\r\nb\n", bytes: 8, picture: null, hash: hashOf("\uFEFFa\r\nb\n"), kind: "text", lineEnds: "mixed", byteOrderMark: true, editable: true });
    put("latin.txt", Buffer.from([0x80, 0xe9]));
    expect(await look("latin.txt")).toMatchObject({ text: "€é", kind: "text", editable: false, why: expect.stringContaining("not UTF-8") });
    put("data.bin", Buffer.from([1, 0]));
    expect(await look("data.bin")).toMatchObject({ text: null, bytes: 2, kind: "binary", editable: false, why: "This file is not text. You can download it." });
    put("long.txt", "x".repeat(3_000_001));
    expect(await look("long.txt")).toEqual({ text: null, bytes: 3_000_001, picture: null, kind: "text", editable: false, why: "This file is too long to show. You can download it." });
    put(".envrc", "x");
    expect(await look("/workspace/.envrc")).toMatchObject({ actsLater: true, editable: true });
    put("lib/.git/config", "x");
    expect(await look("lib/.git/config")).toMatchObject({ actsLater: true, editable: false, why: "Git keeps its own data here. It cannot be changed by hand." });
    symlinkSync("a.txt", at("link"));
    await expect(look("link")).rejects.toMatchObject({ code: "not-found" });
    await expect(save("link", "x", null)).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("a file that acts later", () => {
  it("is changed only by a person who was asked, never with an API key", async () => {
    put(".envrc", "old");
    put(".vscode/tasks.json", "{}");
    put("a.txt");
    const base = hashOf("old");
    const reason = "acts-later";
    expect(await save(".envrc", "new", base)).toEqual({ saved: false, reason, current: null, hash: null });
    expect([await move(".envrc", "b"), await move("a.txt", ".npmrc")]).toEqual([{ moved: false, reason }, { moved: false, reason }]);
    expect([await remove(".envrc"), await remove(".vscode", { everything: true })]).toEqual([{ removed: false, reason, files: 0 }, { removed: false, reason, files: 0 }]);
    expect(await upload(".envrc", "new", "&replace=1")).toEqual({ status: 409, body: { problem: actsLater, reason } });
    const key = await makeKey("change");
    const evenIfActsLater = true;
    for (const [method, params] of [["saveFile", { path: ".envrc", text: "new", base }], ["move", { from: ".envrc", to: "b" }], ["remove", { path: ".envrc" }]] as const) {
      expect(await withKey(key, `workspaces.${method}`, { id, ...params, evenIfActsLater })).toMatchObject({ status: 403, body: { error: { message: byKey } } });
    }
    expect(await upload(".envrc", "new", "&replace=1&evenIfActsLater=1", ada, key)).toMatchObject({ status: 403, body: { problem: byKey } });
    expect([text(".envrc"), readdirSync(at("")).sort(), await history(".envrc")]).toEqual(["old", [".envrc", ".vscode", "a.txt"], []]);

    const saved = await save(".envrc", "new", base, { evenIfActsLater });
    if (!saved.saved) throw new Error(saved.reason);
    expect(await withKey(key, "workspaces.undoFile", { id, act: saved.act })).toMatchObject({ status: 403, body: { error: { message: byKey } } });
    expect(await upload(".envrc", "newer", "&replace=1&evenIfActsLater=1")).toMatchObject({ status: 200, body: { hash: hashOf("newer"), bytes: 5 } });
    expect([await move(".envrc", ".npmrc", { evenIfActsLater }), await remove(".npmrc", { evenIfActsLater })]).toMatchObject([{ moved: true }, { removed: true }]);
  });
  it("stays as it is while a command runs, and nobody is asked for nothing", async () => {
    put(".envrc", "old");
    vi.spyOn(server.core.services.workspaceManager, "commandRuns").mockReturnValue(true);
    for (const more of [{}, { evenIfActsLater: true }]) {
      for (const change of [() => save(".envrc", "new", hashOf("old"), more), () => move(".envrc", "b", more), () => remove(".envrc", more)]) await expect(change()).rejects.toThrow(stillRuns);
      expect(await upload(".envrc", "new", `&replace=1${"evenIfActsLater" in more ? "&evenIfActsLater=1" : ""}`)).toEqual({ status: 409, body: { problem: stillRuns } });
    }
    expect(text(".envrc")).toBe("old");
    expect(await save("a.txt", "x", null)).toMatchObject({ saved: true });
  });
});

describe("removing, moving and undoing", () => {
  it("leaves a folder with a repository alone without a question", async () => {
    put("vendor/lib/.git/HEAD", "x");
    for (const more of [{}, { everything: true, forGood: true }]) await expect(remove("vendor", more)).rejects.toThrow("There is a Git repository in vendor/lib.");
    await expect(move("vendor", "b")).rejects.toThrow("There is a Git repository in vendor/lib.");
    await expect(save("vendor/lib/.git/HEAD", "y", hashOf("x"))).rejects.toThrow("Git keeps its own data here. It cannot be changed by hand.");
    expect(text("vendor/lib/.git/HEAD")).toBe("x");
  });
  it("asks about the files of a folder, and brings them all back", async () => {
    for (const path of ["f/a", "f/b"]) put(path);
    expect(await remove("f")).toEqual({ removed: false, reason: "holds-files", files: 2 });
    // That they may go for good says nothing about files that nobody was told of.
    expect(await remove("f", { forGood: true })).toEqual({ removed: false, reason: "holds-files", files: 2 });
    const gone = await remove("f", { everything: true });
    if (!gone.removed || gone.act === null) throw new Error("Not removed, or not kept.");
    expect(existsSync(at("f"))).toBe(false);
    expect(await ada.call("workspaces.undoFile", { id, act: gone.act })).toEqual({ undone: true });
    expect([text("f/a"), text("f/b")]).toEqual(["f/a", "f/b"]);
  });
  it("deletes for good only what the person said may go for good", async () => {
    put("f/large");
    truncateSync(at("f/large"), 50 * MB + 1);
    const tooLarge = { removed: false, reason: "too-large", files: 1 };
    expect([await remove("f"), await remove("f", { everything: true }), await remove("f/large"), await remove("f/large", { everything: true })]).toEqual([tooLarge, tooLarge, tooLarge, tooLarge]);
    expect(await remove("f", { forGood: true })).toEqual({ removed: false, reason: "holds-files", files: 1 });
    expect(statSync(at("f/large")).size).toBe(50 * MB + 1);
    expect(await remove("f", { everything: true, forGood: true })).toEqual({ removed: true, act: null });
    expect(existsSync(at("f"))).toBe(false);
  });
  it("undoes nothing that would be gone for good by it, unless the person says so", async () => {
    expect(await sendLarge("large", 50 * MB + 1)).toBe(200);
    const act = (await history("large"))[0]?.act as string;
    expect(await ada.call("workspaces.undoFile", { id, act })).toEqual({ undone: false, reason: "too-large" });
    expect(existsSync(at("large"))).toBe(true);
    expect(await ada.call("workspaces.undoFile", { id, act, forGood: true })).toEqual({ undone: true });
    expect(existsSync(at("large"))).toBe(false);
  });
  it("never moves over something, and tells open pages what changed", async () => {
    for (const path of ["a.txt", "b.txt"]) put(path);
    expect(await move("a.txt", "b.txt")).toEqual({ moved: false, reason: "exists" });
    const before = ada.events.length;
    expect(await move("/workspace/a.txt", "c.txt")).toMatchObject({ moved: true });
    await ada.call("workspaces.makeFolder", { id, path: "new/folder" });
    expect(statSync(at("new/folder")).isDirectory()).toBe(true);
    expect(ada.events.slice(before).filter((event) => event.type === "workspace.files")).toEqual([{ type: "workspace.files", id, paths: ["a.txt", "c.txt"], by: "person" }, { type: "workspace.files", id, paths: ["new/folder"], by: "person" }]);
  });
});

describe("a file that is uploaded", () => {
  const left = () => { const folder = join(space().folder, "tmp"); return existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith("upload-")) : []; };
  it("replaces another only when it is told to, and keeps its rights and what it replaced", async () => {
    expect(await upload("new/a.sh", "one")).toEqual({ status: 200, body: { act: expect.any(String), hash: hashOf("one"), bytes: 3 } });
    chmodSync(at("new/a.sh"), 0o755);
    expect(await upload("new/a.sh", "two")).toEqual({ status: 409, body: { problem: taken, reason: "exists" } });
    const { body } = await upload("new/a.sh", "two", "&replace=1");
    expect([text("new/a.sh"), statSync(at("new/a.sh")).mode & 0o777]).toEqual(["two", 0o755]);
    expect(await ada.call("workspaces.undoFile", { id, act: body.act as string })).toEqual({ undone: true });
    expect([text("new/a.sh"), left()]).toEqual(["one", []]);
    expect((await upload("empty", "")).status).toBe(200);
    expect((await upload("a/../b", "x")).status).toBe(400);
    expect((await upload(".git/hooks/x", "x")).status).toBe(403);
  });
  it("can have 200 MB, which are never in memory together", async () => {
    expect((await ada.http("POST", address("video.mov"), "x", { "content-length": String(200 * MB + 1) }).catch(() => ({ status: 413 }))).status).toBe(413);
    expect(existsSync(at("video.mov"))).toBe(false);
    // What is still held, without what only waits to be cleared away. Sending is part of this process too.
    setFlagsFromString("--expose-gc");
    const clear = runInNewContext("gc") as () => void;
    const held = () => { clear(); return process.memoryUsage().arrayBuffers; };
    const before = held();
    let most = before;
    expect(await sendLarge("large.bin", 150 * MB, 150 * MB, (done) => { if (done % (10 * MB) === 0) most = Math.max(most, held()); })).toBe(200);
    expect(statSync(at("large.bin")).size).toBe(150 * MB);
    expect((most - before) / MB).toBeLessThan(50);
    expect(left()).toEqual([]);
  });
  it("leaves nothing when whoever sent it goes away", async () => {
    await sendLarge("half.bin", 20 * MB, 10 * MB);
    await expect.poll(left).toEqual([]);
    expect([existsSync(at("half.bin")), await history("half.bin")]).toEqual([false, []]);
    expect(server.log.filter((line) => line.includes("workspace-file"))).toEqual([]);
  });
  it("needs a key that may change things, and a workspace of one's own", async () => {
    expect(await upload("a.txt", "x", "", ada, await makeKey("read"))).toMatchObject({ status: 403, body: { problem: "This API key is for reading only." } });
    expect((await upload("a.txt", "x", "", ada, await makeKey("change"))).status).toBe(200);
    const bob = await member(server, ada);
    expect((await bob.http("POST", address("a.txt"), "x")).status).toBe(404);
    expect((await ada.http("POST", address("b.txt"), "x", { origin: "http://elsewhere.example" })).status).toBe(401);
    expect([text("a.txt"), readdirSync(at(""))]).toEqual(["x", ["a.txt"]]);
  });
});

describe("while the assistant works", () => {
  const agent = async () => (await ada.call("conversations.create", { kind: "agent", workspaceId: id, mode: "accept-edits", effort: "off" })).id;
  const turnOf = (r: FakeRequest) => r.messages.filter((message) => message.role === "assistant").length;
  const notices = (view: Result<"conversations.open">) => view.events.flatMap((event) => (event.kind === "notice" && event.body.label.startsWith("user-files:") ? [event.body.text] : []));
  const tells = (names: string) => `The user changed these files themselves: ${names}. Read them again before you change them.`;

  it("a file of a helper is asked about first", async () => {
    server.model.script = (r): FakeReply => {
      const helper = JSON.stringify(r.messages).includes("[mine]") && r.messages.every((message) => !JSON.stringify(message).includes("\"delegate\""));
      if (helper) return { text: "word ".repeat(3000), delayMs: 20 };
      return turnOf(r) ? { text: "Done." } : { calls: [{ name: "delegate", args: { tasks: [{ id: "a", helper: "builder", task: "[mine]", files: ["src/a.txt"] }] } }] };
    };
    put("src/a.txt", "one");
    put("b.txt", "one");
    const talk = await agent();
    await ada.call("conversations.send", { id: talk, text: "go" });
    try {
      await expect.poll(() => space().conversations.all().some((entry) => entry.parentId === talk && server.core.services.engine.isRunning(entry.id)), { timeout: 30_000 }).toBe(true);
      const reason = "helper";
      expect(await save("src/a.txt", "two", hashOf("one"))).toEqual({ saved: false, reason, current: null, hash: null });
      expect([await move("src/a.txt", "c"), await move("src", "c"), await remove("src", { everything: true })]).toEqual([{ moved: false, reason }, { moved: false, reason }, { removed: false, reason, files: 0 }]);
      expect(await upload("src/a.txt", "two", "&replace=1")).toEqual({ status: 409, body: { problem: "A helper is working on this file.", reason } });
      expect(text("src/a.txt")).toBe("one");
      expect(await save("b.txt", "two", hashOf("one"))).toMatchObject({ saved: true });
      expect(await save("src/a.txt", "two", hashOf("one"), { evenIfHelper: true })).toMatchObject({ saved: true });
      expect((await upload("src/a.txt", "three", "&replace=1&evenIfHelper=1")).status).toBe(200);
    } finally { await ada.call("conversations.stop", { id: talk }); await ada.settled(talk); }
  });

  it("it is told once what the person changed, between two steps and with the next message", async () => {
    await save("before.txt", "x", null);
    server.model.script = (r) => (turnOf(r) === 0 ? { calls: [{ name: "ask_user", args: { question: "Which one?" } }] } : { text: "Done." });
    const talk = await agent();
    await ada.call("conversations.send", { id: talk, text: "ask me" });
    await expect.poll(async () => (await ada.call("conversations.open", { id: talk })).pending.length, { timeout: 30_000 }).toBe(1);
    let base: string | null = null;
    for (const content of ["1", "2", "3"]) { const saved = await save("a.txt", content, base); if (!saved.saved) throw new Error(saved.reason); base = saved.hash; }
    const [pending] = (await ada.call("conversations.open", { id: talk })).pending;
    await ada.call("conversations.answer", { id: talk, requestId: pending?.id as string, answer: { kind: "question", text: "this" } });
    expect(notices(await ada.settled(talk))).toEqual([tells("a.txt")]);
    expect(notices(await ada.say(talk, "go on"))).toHaveLength(1);
    for (let index = 0; index < 27; index++) await save(`f${String(index).padStart(2, "0")}`, "x", null);
    const names = Array.from({ length: 20 }, (_, index) => `f${String(index).padStart(2, "0")}`).join(", ");
    expect(notices(await ada.say(talk, "go on"))).toEqual([tells("a.txt"), tells(`${names} and 7 more`)]);
    expect(JSON.stringify(server.model.requests.at(-1)?.messages)).toContain("and 7 more");
    expect(notices(await ada.say(talk, "go on"))).toHaveLength(2);
  });

  it("open pages are told which files it wrote", async () => {
    server.model.script = (r) => (r.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "write", args: { path: "/workspace/a.txt", content: "x" } }, { name: "write", args: { path: "/tmp/b.txt", content: "x" } }] });
    const before = ada.events.length;
    await ada.say(await agent(), "go");
    expect(ada.events.slice(before).filter((event) => event.type === "workspace.files")).toEqual([{ type: "workspace.files", id, paths: ["a.txt"], by: "assistant" }]);
  });
});
