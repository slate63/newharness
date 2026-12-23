import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { editTool, writeTool } from "../../../packages/core/src/tools/files.ts";
import { Engines } from "../../../packages/core/src/workspace/engines/engines.ts";
import { LocalWorkspace } from "../../../packages/core/src/workspace/local.ts";
import { Workspaces } from "../../../packages/core/src/workspace/registry.ts";
import { createHarness } from "../../fixtures/harness.ts";

const stale = "The file changed since it was read. Read it again.";

/** An agent on a scripted model. The person says yes to every question, after `meanwhile` has happened. */
async function setup() {
  let next: { name: string; args: object } | undefined;
  const h = await createHarness(() => { const call = next; next = undefined; return call ? { calls: [call] } : { text: "Done." }; }, { tools: () => [editTool(h.spaces, workspaces), writeTool(h.spaces, workspaces)] });
  const workspaces = new Workspaces(new Engines());
  const folder = join(h.dir, "work");
  mkdirSync(folder);
  workspaces.agentFolder = () => folder;
  h.connectFiles(workspaces);
  const { id } = h.create({ kind: "agent", workspaceId: "w", window: "agent", mode: "ask" });
  let asked = 0;
  h.bus.add({ userId: "ada", sessionId: "answers", open: new Set([id]), send: (event) => {
    const request = event.type === "conversation.pending" ? event.pending[0] : undefined;
    if (!request) return;
    asked += 1;
    person.meanwhile();
    setTimeout(() => h.engine.answer(h.ada, id, request.id, { kind: "permission", allow: true }), 0);
  } });
  const person = { meanwhile: () => {} };
  /** Has the model make one call and gives what it was answered. */
  const call = async (name: "edit" | "write", args: object) => {
    next = { name, args };
    await h.say(id, name);
    const event = h.ada.storeFor(id).path(id).findLast((entry) => entry.kind === "tool");
    if (event?.kind !== "tool") throw new Error("No tool ran.");
    return event.body;
  };
  const at = (name: string) => join(folder, name);
  return { person, call, folder, at, put: (name: string, text: string) => writeFileSync(at(name), text), text: (name: string) => readFileSync(at(name), "utf8"), asked: () => asked };
}
afterEach(() => { vi.restoreAllMocks(); });

describe("while the question about a change is open", () => {
  it("a file that somebody changed is left alone", async () => {
    const h = await setup();
    for (const [name, args] of [["edit", { path: "a.txt", old_text: "one", new_text: "1" }], ["write", { path: "a.txt", content: "all new\n" }]] as const) {
      h.put("a.txt", "one\n");
      h.person.meanwhile = () => h.put("a.txt", "other");
      expect(await h.call(name, args), name).toMatchObject({ ok: false, text: stale });
      expect(h.text("a.txt")).toBe("other");
    }
    expect(h.asked()).toBe(2);
    expect(readdirSync(h.folder)).toEqual(["a.txt"]);
  });
  it("a file that somebody made is not replaced", async () => {
    const h = await setup();
    h.person.meanwhile = () => h.put("new.txt", "other");
    expect(await h.call("write", { path: "new.txt", content: "mine\n" })).toMatchObject({ ok: false, text: stale });
    expect(h.text("new.txt")).toBe("other");
  });
  it("a file that somebody removed is not made again", async () => {
    const h = await setup();
    for (const [name, args] of [["edit", { path: "a.txt", old_text: "one", new_text: "1" }], ["write", { path: "a.txt", content: "all new\n" }]] as const) {
      h.put("a.txt", "one\n");
      h.person.meanwhile = () => rmSync(h.at("a.txt"));
      expect(await h.call(name, args), name).toMatchObject({ ok: false, text: stale });
      expect(existsSync(h.at("a.txt")), name).toBe(false);
    }
  });
  it("a file that nobody touched is changed, and a new one is made", async () => {
    const h = await setup();
    h.put("a.txt", "one\n");
    expect((await h.call("edit", { path: "a.txt", old_text: "one", new_text: "1" })).ok).toBe(true);
    expect((await h.call("write", { path: "new.txt", content: "mine\n" })).ok).toBe(true);
    expect([h.text("a.txt"), h.text("new.txt")]).toEqual(["1\n", "mine\n"]);
  });
});

describe("a change that is undone because the file would not parse", () => {
  /** Puts something else in the file right after the tool has saved for the `count`th time. */
  const changeAfterSave = (count: number, change: () => void) => {
    const save = LocalWorkspace.prototype.writeText;
    let saves = 0;
    vi.spyOn(LocalWorkspace.prototype, "writeText").mockImplementation(async function (this: LocalWorkspace, ...args) {
      const result = await save.apply(this, args);
      if (++saves === count) change();
      return result;
    });
  };
  it("does not take away what somebody saved right after it", async () => {
    const h = await setup();
    h.put("a.json", '{"a": 1}');
    changeAfterSave(1, () => h.put("a.json", "other"));
    expect(await h.call("edit", { path: "a.json", old_text: "1}", new_text: "1" })).toMatchObject({ ok: false, text: stale });
    expect(h.text("a.json")).toBe("other");
  });
  it("is not made a second time over what somebody saved, when the file did not parse before either", async () => {
    const h = await setup();
    h.put("a.json", '{"a": ');
    changeAfterSave(2, () => h.put("a.json", "other"));
    expect(await h.call("edit", { path: "a.json", old_text: "a", new_text: "b" })).toMatchObject({ ok: false, text: stale });
    expect(h.text("a.json")).toBe("other");
  });
  it("still puts the old text back when nobody touched the file", async () => {
    const h = await setup();
    h.put("a.json", '{"a": 1}');
    expect((await h.call("edit", { path: "a.json", old_text: "1}", new_text: "1" })).text).toContain("The change was undone");
    expect(h.text("a.json")).toBe('{"a": 1}');
  });
});

describe("the rights of a file", () => {
  it("stay as they were when it is changed", async () => {
    const h = await setup();
    for (const [name, mode] of [["run.sh", 0o755], ["private.txt", 0o640]] as const) {
      h.put(name, "one\n");
      chmodSync(h.at(name), mode);
      expect((await h.call("edit", { path: name, old_text: "one", new_text: "two" })).ok).toBe(true);
      expect(statSync(h.at(name)).mode & 0o7777).toBe(mode);
      expect((await h.call("write", { path: name, content: "three\n" })).ok).toBe(true);
      expect(statSync(h.at(name)).mode & 0o7777).toBe(mode);
    }
  });
  // Nothing is closed to the root user.
  it.skipIf(process.getuid?.() === 0)("that keep the server out are named to the model, and nothing is changed", async () => {
    const h = await setup();
    h.put("a.txt", "one\n");
    chmodSync(h.folder, 0o555);
    try {
      for (const [name, args] of [["edit", { path: "a.txt", old_text: "one", new_text: "1" }], ["write", { path: "new.txt", content: "x" }]] as const) {
        expect(await h.call(name, args), name).toMatchObject({ ok: false, text: "The server may not write here. Check the folder's rights." });
      }
      expect(readdirSync(h.folder)).toEqual(["a.txt"]);
      expect(h.text("a.txt")).toBe("one\n");
    } finally { chmodSync(h.folder, 0o755); }
  });
});
