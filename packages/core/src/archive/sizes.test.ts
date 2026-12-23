import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UserSpaces } from "../users/space.ts";
import { countedOnce, leaving, needFewer, sizesOf } from "./sizes.ts";

let root: string;
const put = (path: string, bytes: number) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), Buffer.alloc(bytes)); };
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "nh-sizes-")); });
afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });

it("counts history and packages at any depth, one inside another only once", async () => {
  put("a.txt", 1);
  put("app/.venv/lib/x.py", 10);
  put("app/__pycache__/x.pyc", 20);
  put("app/node_modules/b/.git/config", 40);
  put("app/node_modules.txt", 2);
  put("sub/.git", 100);
  put("sub/.github/w.yml", 4);
  put("tools/node_modules", 8);
  symlinkSync("..", join(root, "app/up"));
  expect(await sizesOf(root)).toEqual({ bytes: 185, files: 8, gitBytes: 100, packageBytes: 70, whole: true });
  expect(await sizesOf(root, { skip: leaving(["packages"]) })).toMatchObject({ bytes: 115, packageBytes: 0 });
  expect(await sizesOf(root, { skip: leaving(["git"]) })).toMatchObject({ bytes: 45, gitBytes: 0 });
});

it("answers with what it has when it is called off, and says that this is not all", async () => {
  for (let i = 0; i < 20; i++) put(`f${i}`, 1);
  const stop = new AbortController();
  let seen = 0;
  const sizes = await sizesOf(root, { signal: stop.signal, skip: () => { if (++seen === 5) stop.abort(); return false; } });
  expect(sizes).toEqual({ bytes: 5, files: 5, gitBytes: 0, packageBytes: 0, whole: false });
  await expect(sizesOf(join(root, "none"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps a count for a minute, for one person and one choice", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const services = { spaces: {} as UserSpaces };
  put("a", 1);
  const count = (user = "ada", choice = {}) => countedOnce(services, user, root, choice).then((sizes) => sizes.files);
  expect(await count()).toBe(1);
  put("b", 1);
  put(".git/c", 1);
  expect(await count()).toBe(1);
  expect(await count("bob")).toBe(3);
  expect(await count("ada", { leaveOut: ["git"] })).toBe(2);
  expect(await count("ada", { below: ".git" })).toBe(1);
  vi.advanceTimersByTime(60_000);
  expect(await count()).toBe(3);
  await expect(countedOnce(services, "ada", join(root, "none"))).rejects.toThrow();
  mkdirSync(join(root, "none"));
  expect(await countedOnce(services, "ada", join(root, "none"))).toMatchObject({ files: 0 });
});

it("takes 300,000 files and no more", () => {
  needFewer(300_000);
  expect(() => needFewer(300_001)).toThrow("This has more than 300,000 files. Leave out the installed packages, or download folder by folder.");
});
