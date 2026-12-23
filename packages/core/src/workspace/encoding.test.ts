import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { sha256 } from "../storage/ids.ts";
import { editTool, writeTool } from "../tools/files.ts";
import { readTool } from "../tools/read.ts";
import { Engines } from "./engines/engines.ts";
import { Workspaces } from "./registry.ts";

const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
const mark = Buffer.from([0xef, 0xbb, 0xbf]);
const notText = "/workspace/a.txt is not UTF-8 text, so it cannot be edited here. Nothing was changed.";
const stale = "The file changed since it was read. Read it again.";

/** An agent on a scripted model, with the real tools for files in a folder of its own. */
async function setup(over: Partial<Omit<StoredConversation, "parentId">> = {}) {
  let next: { name: string; args: object } | undefined;
  const h = await createHarness(() => { const call = next; next = undefined; return call ? { calls: [call] } : { text: "Done." }; }, { tools: () => [readTool(h.spaces, workspaces), editTool(h.spaces, workspaces), writeTool(h.spaces, workspaces)] });
  const workspaces = new Workspaces(new Engines());
  const folder = join(h.dir, "work");
  mkdirSync(folder);
  workspaces.agentFolder = () => folder;
  h.connectFiles(workspaces);
  const begin = () => h.create({ kind: "agent", workspaceId: "w", window: "agent", mode: "accept-edits", ...over }).id;
  const id = begin();
  /** Has the model make one call and gives what it was answered. */
  const call = async (name: string, args: object, conversation = id) => {
    next = { name, args };
    await h.say(conversation, name);
    const event = h.ada.storeFor(conversation).path(conversation).findLast((entry) => entry.kind === "tool");
    if (event?.kind !== "tool") throw new Error("No tool ran.");
    return event.body;
  };
  const file = join(folder, "a.txt");
  return {
    ...h, id, begin, call, folder, file, put: (content: string | Buffer) => writeFileSync(file, content), bytes: () => readFileSync(file),
    read: (more: object = {}, conversation = id) => call("read", { path: "a.txt", ...more }, conversation),
    edit: (old_text: string, new_text: string, conversation = id) => call("edit", { path: "a.txt", old_text, new_text }, conversation),
    write: (content: string, conversation = id) => call("write", { path: "a.txt", content }, conversation),
  };
}

describe("a file that is not UTF-8", () => {
  it("is shown with a warning at the end of every part", async () => {
    const h = await setup();
    h.put(Buffer.concat([latin1, latin1]));
    const warning = "[This file is not UTF-8 text, so some characters may be wrong and it cannot be edited here.]";
    const whole = await h.read();
    expect(whole).toMatchObject({ ok: true, detail: { path: "/workspace/a.txt", hash: sha256(Buffer.concat([latin1, latin1])) } });
    expect(whole.text).toMatch(/^1\tcaf/);
    expect(whole.text.endsWith(`\n${warning}`)).toBe(true);
    const part = await h.read({ count: 1 });
    expect(part.text).toContain("Continue with start: 2.");
    expect(part.text.endsWith(`\n${warning}`)).toBe(true);
  });
  it("is changed by neither edit nor write, read before or not", async () => {
    const h = await setup();
    h.put(latin1);
    for (const readBefore of [false, true]) {
      if (readBefore) await h.read();
      expect(await h.edit("caf", "tea")).toMatchObject({ ok: false, text: notText });
      expect(await h.write("tea\n")).toMatchObject({ ok: false, text: notText });
      // What the model saw is not what the file holds.
      expect(await h.write("caf\uFFFD\n")).toMatchObject({ ok: false, text: notText });
      expect(h.bytes()).toEqual(latin1);
    }
  });
  it("is told apart from UTF-8 with letters of any kind", async () => {
    const h = await setup();
    h.put("café 日本 🙂\n");
    expect((await h.read()).text).toBe("1\tcafé 日本 🙂");
    expect((await h.edit("café", "thé")).ok).toBe(true);
    expect(h.bytes().toString()).toBe("thé 日本 🙂\n");
  });
});

describe("a byte order mark", () => {
  it("stays when a file is edited", async () => {
    const h = await setup();
    h.put(Buffer.concat([mark, Buffer.from("one\ntwo\n")]));
    expect((await h.edit("two", "2")).ok).toBe(true);
    // The model may copy the mark with the first line and leave it out of the new one, or the other way round.
    expect((await h.edit("\uFEFFone", "1")).ok).toBe(true);
    expect(h.bytes()).toEqual(Buffer.concat([mark, Buffer.from("1\n2\n")]));
    expect((await h.edit("1\t1", "\uFEFFuno")).ok).toBe(true);
    expect(h.bytes()).toEqual(Buffer.concat([mark, Buffer.from("uno\n2\n")]));
  });
  it("is no passage by itself", async () => {
    const h = await setup();
    h.put(Buffer.concat([mark, Buffer.from("one\n")]));
    expect((await h.edit("\uFEFF", "x")).ok).toBe(false);
    expect(h.bytes()).toEqual(Buffer.concat([mark, Buffer.from("one\n")]));
  });
});

describe("a file that changed since the model saw it", () => {
  it("is not edited or replaced until it is read again", async () => {
    const h = await setup();
    h.put("one\n");
    await h.read();
    h.put("one\nmine\n");
    expect(await h.edit("one", "1")).toMatchObject({ ok: false, text: stale });
    expect(await h.write("all new\n")).toMatchObject({ ok: false, text: stale });
    expect(h.bytes().toString()).toBe("one\nmine\n");
    await h.read();
    expect((await h.edit("one", "1")).ok).toBe(true);
    expect(h.bytes().toString()).toBe("1\nmine\n");
  });
  it("is not replaced after the model wrote it itself", async () => {
    const h = await setup();
    expect((await h.write("one\n")).detail).toMatchObject({ hash: sha256("one\n"), created: true });
    h.put("mine\n");
    expect(await h.write("two\n")).toMatchObject({ ok: false, text: stale });
    expect(h.bytes().toString()).toBe("mine\n");
  });
  it("is noticed when it was empty before", async () => {
    const h = await setup();
    h.put("");
    await h.read();
    h.put("mine\n");
    expect(await h.write("two\n")).toMatchObject({ ok: false, text: stale });
  });
  it("is noticed when it changes while the person is asked", async () => {
    const h = await setup({ mode: "ask" });
    let meanwhile: string | Buffer = "one\nmine\n";
    h.bus.add({ userId: "ada", sessionId: "answers", open: new Set([h.id]), send: (event) => {
      const request = event.type === "conversation.pending" ? event.pending[0] : undefined;
      if (!request) return;
      h.put(meanwhile);
      setTimeout(() => h.engine.answer(h.ada, h.id, request.id, { kind: "permission", allow: true }), 0);
    } });
    h.put("one\n");
    expect(await h.edit("one", "1")).toMatchObject({ ok: false, text: stale });
    expect(h.bytes().toString()).toBe("one\nmine\n");
    // Never read, so any text could be replaced, but not what is no UTF-8 by now.
    meanwhile = latin1;
    expect(await h.write("two\n")).toMatchObject({ ok: false, text: notText });
    expect(h.bytes()).toEqual(latin1);
  });
});

describe("a file the model may change", () => {
  it("is changed several times in a row after one look, and names what was written each time", async () => {
    const h = await setup();
    h.put("one\ntwo\n");
    await h.read();
    expect((await h.edit("one", "1")).detail).toMatchObject({ hash: sha256("1\ntwo\n") });
    expect((await h.edit("two", "2")).detail).toMatchObject({ hash: sha256("1\n2\n") });
    expect((await h.write("three\n")).detail).toMatchObject({ hash: sha256("three\n"), created: false });
    expect((await h.edit("three", "3")).ok).toBe(true);
    expect(h.bytes().toString()).toBe("3\n");
  });
  it("is replaced without having been read", async () => {
    const h = await setup();
    h.put("one\n");
    expect((await h.write("two\n")).ok).toBe(true);
    expect(h.bytes().toString()).toBe("two\n");
  });
  it("is made again when it was deleted meanwhile", async () => {
    const h = await setup();
    h.put("one\n");
    await h.read();
    rmSync(h.file);
    expect((await h.write("two\n")).ok).toBe(true);
  });
  it("can be edited after a call that failed, because the last look still counts", async () => {
    const h = await setup();
    h.put("one\n");
    await h.read();
    const failed = await h.edit("absent", "x");
    expect(failed.ok).toBe(false);
    expect(failed.detail).not.toHaveProperty("hash");
    expect((await h.edit("one", "1")).ok).toBe(true);
  });
  it("can be edited after a change that was undone because the file would not parse, and after one that was saved all the same", async () => {
    const h = await setup();
    const file = join(h.folder, "a.json");
    const edit = (old_text: string, new_text: string) => h.call("edit", { path: "a.json", old_text, new_text });
    writeFileSync(file, '{"a": 1}');
    await h.call("read", { path: "a.json" });
    const undone = await edit("1}", "1");
    expect(undone.ok).toBe(false);
    expect(undone.detail ?? {}).not.toHaveProperty("hash");
    expect((await edit("1", "2")).ok).toBe(true);
    writeFileSync(file, '{"a": ');
    await h.call("read", { path: "a.json" });
    expect((await edit("a", "b")).detail).toMatchObject({ hash: sha256('{"b": ') });
    expect((await edit('"b": ', '"b": 3}')).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe('{"b": 3}');
  });
  it("is judged by what the same conversation saw, not another", async () => {
    const h = await setup();
    const other = h.begin();
    h.put("one\n");
    await h.read();
    await h.read({}, other);
    expect((await h.edit("one", "1")).ok).toBe(true);
    expect(await h.edit("1", "2", other)).toMatchObject({ ok: false, text: stale });
  });
});
