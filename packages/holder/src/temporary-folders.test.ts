/** TEMPORARY. What the server is told of mounted folders, with a server that is made up. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeIdentity } from "@newharness/protocol/holder-channel";
import { expect, it, vi } from "vitest";
import { MountedFolders } from "./folders.ts";
import { Holder } from "./holder.ts";
import { Side, wires } from "./temporary-side.ts";

const until = (is: () => unknown) => vi.waitFor(() => { if (!is()) throw new Error("not yet"); }, 5000);
it("offers folders by name, says no path, and ends what is gone", async () => {
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), "very-own-place-")));
  const root = join(top, "folders"), data = join(top, "data");
  for (const each of ["project", "papers", ".hidden", "@eaDir"]) mkdirSync(join(root, each), { recursive: true });
  mkdirSync(data); writeFileSync(join(root, "file"), ""); symlinkSync(data, join(root, "link")); writeFileSync(join(root, "project/a.txt"), "one\n");
  const lines: string[] = [], log = (line: string) => void lines.push(line);
  const make = () => new MountedFolders({ root, file: join(data, "runner/folders.json"), own: [data], log });
  const folders = make(); expect(folders.look()).toBe(true); expect(folders.look()).toBe(false);
  expect(folders.list().map(({ held }) => [held.name, held.mode, held.trusted, held.answersFromWeb])).toEqual([["papers", "auto-run", false, true], ["project", "auto-run", false, true]]);
  const again = make(); again.look(); expect(again.list()).toEqual(folders.list());
  // Its own data below /folders is not offered, nor what holds it.
  const own = new MountedFolders({ root, file: join(data, "other.json"), own: [join(root, "papers/data")], log }); own.look(); expect(own.list().map(({ held }) => held.name)).toEqual(["project"]);
  writeFileSync(join(data, "broken.json"), "{"); const broken = new MountedFolders({ root, file: join(data, "broken.json"), own: [], log }); broken.look(); expect(broken.list()).toEqual([]); expect(readFileSync(join(data, "broken.json"), "utf8")).toBe("{");

  const [mine, theirs] = wires(), server = makeIdentity();
  let given = false, hosts: unknown[] = [];
  const engine = { open: (place: { roots: () => unknown[] }) => ({ run: (_c: string, { signal }: { signal: AbortSignal }) => { hosts = place.roots(); return new Promise((_, fail) => { signal.addEventListener("abort", () => fail(signal.reason as Error)); }); }, background: () => [], close: async () => {} }) };
  const holder = new Holder({ wire: () => (given ? new Promise(() => {}) : ((given = true), Promise.resolve(mine))), kind: "runner", identity: makeIdentity(), server: { key: server.key, address: "x" }, folders: () => folders.list(), dataDir: join(data, "servers"), engine: engine as never, abilities: ["commands"], platform: "p", appVersion: "1", log });
  void holder.run();
  const side = await new Side(theirs).greet(server);
  await until(() => holder.connected);
  const f1 = folders.list().find(({ held }) => held.name === "project")?.held.id as string, more = { folderId: f1, conversationId: "c1" };
  const result = async (n: number, call: object) => { side.call(n, call, more); await until(() => side.results(n).length); return side.results(n)[0]; };
  expect(await result(1, { do: "readText", path: "/workspace/a.txt" })).toMatchObject({ ok: true, value: { text: "one\n" } });
  expect(await result(2, { do: "readText", path: "/workspace/none.txt" })).toMatchObject({ ok: false });
  expect(await result(3, { do: "readText", path: "/workspace/../papers/x" })).toMatchObject({ ok: false, problem: "invalid" });
  expect(await result(4, { do: "writeText", path: "/workspace/b.txt", text: "b", base: null })).toMatchObject({ ok: true });
  expect(await result(5, { do: "terminal.open", id: "t", hosts: [], cols: 80, rows: 24 })).toMatchObject({ ok: false, problem: "refused" });
  expect(await result(6, { do: "port.open", handle: "bg1", port: 80 })).toMatchObject({ ok: false, problem: "refused" });
  // It goes away while a command runs.
  const run = { do: "run", command: "x", environment: {}, timeoutMs: 60_000, hosts: [], files: null };
  side.call(7, run, more); await until(() => hosts.length); expect(hosts).toEqual([{ inside: "/workspace", host: join(root, "project"), writable: true, person: true }]);
  renameSync(join(root, "project"), join(top, "away")); expect(folders.look()).toBe(true); holder.foldersChanged();
  await until(() => side.results(7).length); expect(side.results(7)[0]).toMatchObject({ ok: false, problem: "not-found", message: "This folder is no longer linked." });
  expect(side.got.findLast((m) => m.type === "folders")).toMatchObject({ folders: [{ name: "papers" }] });
  for (const [n, call] of [[8, { do: "writeText", path: "/workspace/c.txt", text: "c", base: null }], [9, run]] as const) expect(await result(n, call)).toMatchObject({ ok: false, problem: "not-found" });
  expect(existsSync(join(root, "project"))).toBe(false); expect(existsSync(join(top, "away/c.txt"))).toBe(false); expect(existsSync(join(data, "servers/copies", f1))).toBe(false);
  // A link in its place is nothing either; the folder itself comes back under its id.
  symlinkSync(join(top, "away"), join(root, "project")); expect(folders.look()).toBe(false); rmSync(join(root, "project"));
  renameSync(join(top, "away"), join(root, "project")); folders.look(); holder.foldersChanged(); expect(folders.list()[1]?.held.id).toBe(f1);
  // Swapped for a link between two looks: no file and no command follows it.
  renameSync(join(root, "project"), join(top, "away")); symlinkSync(join(top, "away"), join(root, "project"));
  for (const [n, call] of [[10, { do: "writeText", path: "/workspace/d.txt", text: "d", base: null }], [11, run]] as const) expect(await result(n, call)).toMatchObject({ ok: false, problem: "not-found" });
  expect(existsSync(join(top, "away/d.txt"))).toBe(false);
  const all = JSON.stringify(side.got); expect(all).toContain("project"); for (const path of [top, "very-own-place", "/folders"]) expect(all).not.toContain(path);
  await holder.close(); rmSync(top, { recursive: true, force: true });
});
