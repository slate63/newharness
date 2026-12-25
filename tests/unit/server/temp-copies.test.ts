import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { joinText, textIn } from "../../../packages/core/src/workspace/join.ts";
import { workFiles } from "../../../packages/core/src/workfiles/workfiles.ts";
import { startLeaving } from "../../fixtures/leaving.ts";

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
