import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { sha256 } from "../../../packages/core/src/storage/ids.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** Told each time a folder of a conversation was copied, so a test can do something at just that moment. */
const copying = vi.hoisted(() => ({ done: undefined as ((from: string) => void) | undefined }));
vi.mock("../../../packages/core/src/workspace/copy-inside.ts", async (original) => {
  const real = await original<typeof import("../../../packages/core/src/workspace/copy-inside.ts")>();
  return { ...real, copyInside: async (...given: Parameters<typeof real.copyInside>) => { await real.copyInside(...given); copying.done?.(given[0]); } };
});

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

/** Runs a program beside the server, as a command that works in the scratch folder does. It says when it has begun. */
async function meanwhile(folder: string, program: string, args: string[], work: () => Promise<void>): Promise<void> {
  const child = spawn(program, args, { cwd: folder, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => { child.once("error", reject); child.stdout.once("data", resolve); });
  try { await work(); expect(child.exitCode).toBeNull(); } finally { child.kill("SIGKILL"); }
}
/** Exchanges the folder d and the link l in one step, which Node cannot do, over and over. */
const exchange = `
import ctypes, sys, time
libc = ctypes.CDLL(None)
swap = (lambda: libc.renamex_np(b"d", b"l", 2)) if sys.platform == "darwin" else (lambda: libc.renameat2(-100, b"d", -100, b"l", 2))
if swap() != 0: sys.exit("cannot exchange")
print("on", flush=True)
while True:
    swap()
    time.sleep(0.00015)
`;
const comeAndGo = 'console.log("on"); for (;;) { for (let i = 0; i < 40; i++) fs.writeFileSync("t" + i, "x"); for (let i = 0; i < 40; i++) fs.rmSync("t" + i); }';
async function chatWithScratch(): Promise<{ id: string; scratch: string }> {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  const scratch = join(space().conversationFolder(id), "scratch");
  mkdirSync(scratch, { recursive: true });
  return { id, scratch };
}
/** Without going through links, which a recursive listing does. */
const filesBelow = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesBelow(join(folder, entry.name)) : [join(folder, entry.name)]));
const scratchOf = (id: string) => join(space().conversationFolder(id), "scratch");

it("never follows a link that a command puts in a folder's place during the copy", async () => {
  const outside = mkdtempSync(join(tmpdir(), "nh-outside-"));
  mkdirSync(join(outside, "deep"));
  for (const name of ["secret", "deep/secret"]) writeFileSync(join(outside, name), "somebody else's");
  const { id, scratch } = await chatWithScratch();
  mkdirSync(join(scratch, "d/deep"), { recursive: true });
  for (let i = 0; i < 5; i++) { writeFileSync(join(scratch, `d/${i}`), "own"); writeFileSync(join(scratch, `d/deep/${i}`), "own"); }
  symlinkSync(outside, join(scratch, "l"));
  await meanwhile(scratch, "python3", ["-c", exchange], async () => {
    for (let i = 0; i < 100; i++) {
      const fork = await ada.call("conversations.fork", { id });
      expect(filesBelow(scratchOf(fork.id)).filter((path) => path.endsWith("secret"))).toEqual([]);
      await ada.call("conversations.delete", { id: fork.id });
    }
  });
}, 60_000);

it("passes over what vanishes meanwhile or cannot be read, and what is not a file", async () => {
  const { id, scratch } = await chatWithScratch();
  mkdirSync(join(scratch, "sub"));
  writeFileSync(join(scratch, "sub/tool"), "kept", { mode: 0o755 });
  symlinkSync("../nowhere", join(scratch, "sub/link"));
  writeFileSync(join(scratch, "closed"), "x");
  chmodSync(join(scratch, "closed"), 0);
  await meanwhile(scratch, process.execPath, ["-e", comeAndGo], async () => {
    for (let i = 0; i < 20; i++) {
      const copy = scratchOf((await ada.call("conversations.fork", { id })).id);
      expect(readFileSync(join(copy, "sub/tool"), "utf8")).toBe("kept");
      expect(lstatSync(join(copy, "sub/tool")).mode & 0o777).toBe(0o755);
      expect(readlinkSync(join(copy, "sub/link"))).toBe("../nowhere");
      // The administrator of a machine can read every file.
      if (process.getuid?.() !== 0) expect(existsSync(join(copy, "closed"))).toBe(false);
    }
  });
});

it("counts towards the person's storage limit, and holds the room only while it copies", async () => {
  const { id, scratch } = await chatWithScratch();
  writeFileSync(join(scratch, "big"), Buffer.alloc(3_000_000));
  const { limits } = await ada.call("server.settings", {});
  const used = await server.core.services.disk.bytes(space().id, 0);
  await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: used + 4_500_000 } });
  try {
    const before = space().conversations.all().length;
    const both = await Promise.allSettled([ada.call("conversations.fork", { id }), ada.call("conversations.fork", { id })]);
    expect(both.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(ada.call("conversations.fork", { id })).rejects.toThrow(/may use/);
    expect(space().conversations.all()).toHaveLength(before + 1);
    await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: used + 7_500_000 } });
    await ada.call("conversations.fork", { id });
  } finally { await ada.confirmed("server.updateSettings", { limits }); }
});

it("takes along only the files that were sent on the branch that is shown", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  const upload = async (to: string, name: string) => (JSON.parse((await ada.http("POST", `/api/upload?conversation=${to}&name=${name}`, `about ${name}`)).body) as { id: string; name: string });
  await ada.say(id, "one", { attachments: [(await upload(id, "left.txt")).id] });
  await ada.call("conversations.send", { id, text: "one again", parentId: null, attachments: [(await upload(id, "sent.txt")).id] });
  await ada.settled(id);
  await upload(id, "notes.txt");
  const fork = await ada.call("conversations.fork", { id });
  expect(readdirSync(join(space().conversationFolder(fork.id), "attachments"))).toEqual(["sent.txt"]);
  expect((await upload(fork.id, "notes.txt")).name).toBe("notes.txt");
  await ada.say(fork.id, "go on");
  expect(sent()).toContain("about sent.txt");
});

/** An agent that waits for an answer, in the mode it began with. */
async function asking(mode: "plan" | "ask", calls: { name: string; args: object }[] = []): Promise<string> {
  const { id: workspaceId } = await ada.call("workspaces.create", { name: `w-${mode}-${calls.length}`, kind: "scratch" });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId, mode });
  server.model.script = (request) => (JSON.stringify(request.messages.at(-1)).includes("another way") ? { text: "Another way." } : { calls: [...calls, { name: "ask_user", args: { question: "Which?" } }] });
  await ada.call("conversations.send", { id, text: "work" });
  await expect.poll(async () => (await ada.call("conversations.open", { id })).pending.length).toBe(1);
  return id;
}

it.each([["plan", "ask", 'The permission mode is now \\"ask\\"'], ["ask", "plan", "Plan mode is on."]] as const)("tells the model of a change from %s to %s made during the step it leaves out", async (from, to, notice) => {
  const id = await asking(from);
  await ada.call("conversations.update", { id, mode: to });
  const fork = await ada.call("conversations.fork", { id });
  expect(fork.mode).toBe(to);
  await ada.say(fork.id, "another way");
  expect(sent()).toContain(notice);
  expect(sent()).not.toContain("Which?");
  await ada.call("conversations.stop", { id });
  server.model.script = () => ({ text: "Hello." });
});

it("lists a skill only where its instructions came along", async () => {
  const { body } = await ada.http("POST", "/api/skill?name=SKILL.md", "---\nname: fruit-words\ndescription: Writes fruit words for fruit lists.\n---\nSay the word quince.");
  await ada.confirmed("skills.install", { stagingId: (JSON.parse(body) as { stagingId: string }).stagingId });
  const id = await asking("ask", [{ name: "activate_skill", args: { name: "fruit-words" } }]);
  expect((await ada.call("conversations.open", { id })).conversation.skills).toHaveLength(1);
  const fork = await ada.call("conversations.fork", { id });
  expect(fork.skills).toEqual([]);
  await ada.say(fork.id, "another way to write fruit words for my fruit lists");
  expect(sent()).toMatch(/Skills that may fit this message: [^.]*fruit-words/);
  await ada.call("conversations.stop", { id });
  server.model.script = () => ({ text: "Hello." });

  const { id: chat } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(chat, "/fruit-words now");
  expect((await ada.call("conversations.fork", { id: chat })).skills).toMatchObject([{ name: "fruit-words" }]);
  await ada.say(chat, "and more");
  const { id: later } = await ada.call("conversations.fork", { id: chat });
  expect((await ada.call("conversations.open", { id: later })).conversation.skills).toMatchObject([{ name: "fruit-words", retired: true }]);
});

it("remembers that its first message was the task of a job, also in a fork of the fork", async () => {
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "jobs", kind: "scratch" });
  const job = await ada.call("jobs.create", { prompt: "count the boats", workspaceId, mode: "ask" });
  await expect.poll(async () => (await ada.call("jobs.list", {})).find(({ id }) => id === job.id)?.state).toBe("finished");
  const fork = await ada.call("conversations.fork", { id: job.conversationId });
  const again = await ada.call("conversations.fork", { id: fork.id });
  expect([fork.fromJob, again.fromJob]).toEqual([true, true]);
  // The browser reads it from here.
  expect((await ada.call("conversations.open", { id: again.id })).conversation.fromJob).toBe(true);

  const { id: plain } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(plain, "hello");
  expect("fromJob" in (await ada.call("conversations.fork", { id: plain }))).toBe(false);
});

it("has no task of a job when the job had not begun", async () => {
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "waiting", kind: "scratch" });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
  space().db.run("INSERT INTO jobs VALUES (?, ?, 'paused', 1, ?, '{}')", `job-${id}`, id, new Date().toISOString());
  const fork = await ada.call("conversations.fork", { id });
  space().db.run("DELETE FROM jobs WHERE id = ?", `job-${id}`);
  expect("fromJob" in fork).toBe(false);
});

it("is found by its title", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.call("conversations.update", { id, title: "Zebra crossing" });
  const fork = await ada.call("conversations.fork", { id });
  expect((await ada.call("search", { query: "zebra" })).map((hit) => hit.conversationId).sort()).toEqual([id, fork.id].sort());
});

/** A chat with so many files that copying them takes a while. */
async function large(files = 1500) {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(id, "one");
  const folder = join(space().conversationFolder(id), "scratch");
  for (let part = 0; part < 30; part++) {
    mkdirSync(join(folder, `d${part}`), { recursive: true });
    for (let file = 0; file < files / 30; file++) writeFileSync(join(folder, `d${part}`, `${file}.txt`), "x");
  }
  return id;
}
const kept = () => readdirSync(join(space().folder, "conversations")).sort();
/** Once the copy has begun, which takes a busy machine a while. */
const copyBegun = () => expect.poll(() => kept().some((name) => name.endsWith(".unfinished")), { timeout: 15_000, interval: 5 }).toBe(true);

it("is seen by nobody until it is whole", async () => {
  const id = await large();
  const before = (await ada.call("conversations.list", {})).length;
  const forking = ada.call("conversations.fork", { id });
  await copyBegun();
  expect(await ada.call("conversations.list", {})).toHaveLength(before);
  const fork = await forking;
  expect(kept().filter((name) => name.endsWith(".unfinished"))).toEqual([]);
  expect(readdirSync(join(space().conversationFolder(fork.id), "scratch"))).toHaveLength(30);
  expect(texts(await ada.say(fork.id, "two"))).toEqual(["one", "Hello.", "two", "Hello."]);
});

it("is refused, and leaves nothing behind, when the original is deleted meanwhile", async () => {
  const id = await large();
  const before = kept().filter((name) => name !== id);
  const forking = ada.call("conversations.fork", { id }).catch((error: unknown) => error);
  await copyBegun();
  await ada.call("conversations.delete", { id });
  expect(await forking).toMatchObject({ code: "not-found" });
  expect(kept()).toEqual(before);
});

it("forgets at a start what a stop of the server cut short", () => {
  const folder = space().unfinishedFolder("left", false);
  mkdirSync(join(folder, "scratch"), { recursive: true });
  const others = kept().filter((name) => name !== "left.unfinished");
  space().clearUnfinished();
  expect(kept()).toEqual(others);
});

it("leaves out what is nested deeper than a path can say, and keeps the rest", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(id, "one");
  const folder = join(space().conversationFolder(id), "scratch");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "a.txt"), "a");
  const child = spawn("python3", ["-c", 'import os\nfor _ in range(100):\n  os.mkdir("n" * 50); os.chdir("n" * 50)\nopen("deep.txt", "w").close()'], { cwd: folder, stdio: "ignore" });
  expect(await new Promise((done) => { child.on("exit", done); })).toBe(0);
  const fork = await ada.call("conversations.fork", { id });
  expect(readdirSync(join(space().conversationFolder(fork.id), "scratch")).sort()).toEqual(["a.txt", "n".repeat(50)]);
});

it.runIf(process.platform === "linux")("copies files whose names are not readable text", async () => {
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(id, "one");
  const folder = join(space().conversationFolder(id), "scratch");
  mkdirSync(folder, { recursive: true });
  const name = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
  const inside = (parent: string) => Buffer.concat([Buffer.from(`${parent}/`), name]);
  writeFileSync(inside(folder), "coffee");
  const fork = await ada.call("conversations.fork", { id });
  expect(readFileSync(inside(join(space().conversationFolder(fork.id), "scratch")), "utf8")).toBe("coffee");
});

it.each([false, true])("keeps what is known of an item, what was entered in it and what search knows of it (incognito: %s)", async (incognito) => {
  const { panel } = server.core.services;
  const { id } = await ada.call("conversations.create", { kind: "chat", incognito });
  const { id: elsewhere } = await ada.call("conversations.create", { kind: "chat" });
  await ada.say(id, "one");
  const source = panel.create(space(), elsewhere, { type: "html", title: "Lisboâ", content: "first", language: "" }, "user", { outside: true, webText: true });
  const item = panel.copy(space(), { conversationId: elsewhere, id: source.id }, id);
  panel.change(space(), id, item.id, { dataOpen: true });
  panel.update(space(), id, item.id, "second");
  panel.save(space(), id, item.id, panel.content(space(), id, item.id).hash, { content: "typed" });
  const { db } = space().storeFor(id);
  db.run("INSERT INTO panel_data (item_id, body, revision, updated_at) VALUES (?, ?, 7, 'then')", item.id, '[["__proto__","kept"]]');
  // Outside of an incognito chat there is one already.
  db.run("DELETE FROM panel_texts WHERE item_id = ?", item.id);
  db.run("INSERT INTO panel_texts (item_id, start, folded, words, at) VALUES (?, 'typed', 'lisboa typed', array_to_tsvector(string_to_array('lisboa typed', ' ')), 'then')", item.id);

  const fork = (await ada.call("conversations.fork", { id })).id;
  const copy = space().storeFor(fork).db;
  const [own] = await ada.call("panel.list", { conversationId: fork });
  expect(own?.id).not.toBe(item.id);
  const [of, its] = [item.id, own?.id as string];
  const rows = (from: typeof db, table: string, key: string, value: string) => from.all(`SELECT * FROM ${table} WHERE ${key} = ? ORDER BY 1, 2`, value).map(({ id: _id, item_id: _item, conversation_id: _conversation, ...row }) => row);
  expect(rows(copy, "panel_items", "id", its)).toMatchObject([{ outside: 1, copied: 1, web_text: 1, data_open: 1 }]);
  expect(rows(copy, "panel_versions", "item_id", its).map(({ number, seen }) => [number, seen])).toEqual([[1, 0], [2, 1], [3, 0]]);
  for (const [table, key] of [["panel_items", "id"], ["panel_versions", "item_id"], ["panel_data", "item_id"], ["panel_texts", "item_id"]] as const) {
    expect(rows(copy, table, key, its), table).toEqual(rows(db, table, key, of));
    expect(rows(copy, table, key, its), table).not.toEqual([]);
  }
  expect(copy.get("SELECT 1 AS one FROM panel_texts WHERE item_id = ? AND words @@ 'lisboa'::tsquery", its)).toBeDefined();
  expect(panel.content(space(), fork, its).content).toBe("typed");
});

it.each([["before", "attachments"], ["after", "panel"]])("holds each item whole when it is changed or removed by hand just %s its files are copied", async (_when, folder) => {
  const { panel } = server.core.services;
  const { id } = await ada.call("conversations.create", { kind: "chat" });
  const make = (content: string) => panel.create(space(), id, { type: "markdown", title: "Page", language: "", content }, "user").id;
  const [typed, removed, long] = [make("before"), make("private"), make("1")];
  for (let number = 2; number <= 200; number++) panel.update(space(), id, long, String(number));
  const own = space().conversationFolder(id);
  copying.done = (from) => {
    if (from !== join(own, folder)) return;
    panel.save(space(), id, typed, panel.content(space(), id, typed).hash, { content: "after" });
    panel.remove(space(), id, removed);
    panel.update(space(), id, long, "201");
    make("too late");
  };
  const fork = await ada.call("conversations.fork", { id }).finally(() => { copying.done = undefined; });
  expect(await ada.call("panel.list", { conversationId: id })).toHaveLength(3);
  const items = await ada.call("panel.list", { conversationId: fork.id });
  const versions = items.map((item) => item.versions.map(({ number, hash }) => {
    const { content } = panel.content(space(), fork.id, item.id, number);
    expect(hash).toBe(sha256(content));
    return content;
  }));
  expect(versions.sort((a, b) => a.length - b.length)).toEqual([["after"], ["1", ...Array.from({ length: 198 }, (_, index) => String(index + 3))]]);
  expect(filesBelow(join(space().conversationFolder(fork.id), "panel")).filter((path) => readFileSync(path, "utf8") === "private")).toEqual([]);
});
