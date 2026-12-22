import { describe, expect, it } from "vitest";
import { crumbs, nameFromUrl } from "./names.ts";

describe("workspace names and paths", () => {
  it("takes the name from an address", () => {
    expect(["https://git.example/team/site.git", "https://git.example/team/site/", "https:", ""].map(nameFromUrl)).toEqual(["site", "site", "", ""]);
  });
  it("leads back through the folders", () => {
    expect(crumbs("src/ui/a.ts")).toEqual([{ name: "src", path: "src" }, { name: "ui", path: "src/ui" }, { name: "a.ts", path: "src/ui/a.ts" }]);
    expect(crumbs("")).toEqual([]);
  });
});
