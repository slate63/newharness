import { describe, expect, it } from "vitest";
import { crumbs, inside, nameFromUrl, touches } from "./names.ts";

describe("workspace names and paths", () => {
  it("takes the name from an address", () => {
    expect(["https://git.example/team/site.git", "https://git.example/team/site/", "https:", ""].map(nameFromUrl)).toEqual(["site", "site", "", ""]);
  });
  it("leads back through the folders", () => {
    expect(crumbs("src/ui/a.ts")).toEqual([{ name: "src", path: "src" }, { name: "ui", path: "src/ui" }, { name: "a.ts", path: "src/ui/a.ts" }]);
    expect(crumbs("")).toEqual([]);
  });
  it("names a path from the top of the workspace", () => {
    expect(["/workspace", "/workspace/a/b.ts", "a/b.ts", "", "workspace/a"].map(inside)).toEqual(["", "a/b.ts", "a/b.ts", "", "workspace/a"]);
  });
  it("knows what a change concerns: the thing itself, what is in it, and what it is in", () => {
    const hit = (path: string, ...paths: string[]) => touches(path, paths);
    expect([hit("src", "src/a.ts"), hit("src/a.ts", "src/a.ts"), hit("src/a.ts", "src"), hit("src", "src/")]).toEqual([true, true, true, true]);
    expect([hit("src", "srcs/a.ts"), hit("src/a.ts", "src/a.tsx"), hit("docs", "a.ts", "src/b.ts")]).toEqual([false, false, false]);
    // The top holds everything, and without a name anything may have changed.
    expect([hit("", "a.ts"), hit("src/a.ts")]).toEqual([true, true]);
  });
});
