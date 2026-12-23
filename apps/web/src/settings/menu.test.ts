import { describe, expect, it } from "vitest";
import { parseRoute, routeAddress } from "../state/route.ts";
import { entryOf, menuGroups } from "./menu.ts";

const all = ["skills", "connectors", "memory", "agent", "jobs", "models", "tools", "account", "privacy", "users", "api"];
const keys = (features: string[], administrator: boolean) => menuGroups(features, administrator).map((group) => [group.key, group.entries.map((entry) => entry.key)]);

describe("the settings menu", () => {
  it("holds everything in three groups for an administrator", () => {
    expect(keys(all, true)).toEqual([
      ["assistant", ["skills", "helpers", "connectors", "memory", "workspaces", "jobs"]],
      ["yours", ["general", "phone", "models", "permissions", "git-hosts", "account", "privacy", "storage", "api"]],
      ["administration", ["users", "server", "address", "audit"]],
    ]);
  });
  it("leaves out administration for a member, and whatever the server does not offer", () => {
    expect(keys(all, false).map(([key]) => key)).toEqual(["assistant", "yours"]);
    expect(keys([], false)).toEqual([["yours", ["general", "phone"]]]);
    expect(keys(["agent"], true)).toEqual([["assistant", ["helpers", "workspaces"]], ["yours", ["general", "phone", "git-hosts"]], ["administration", ["server", "address", "audit"]]]);
  });
  it("leads every entry to a screen that marks the same entry", () => {
    for (const { entries } of menuGroups(all, true)) for (const { key, to } of entries) expect(entryOf(parseRoute(routeAddress(to)))).toBe(key);
  });
  it("marks the entry on detail pages too, and none on the menu itself or outside it", () => {
    expect(entryOf(parseRoute("#/skills/project%3Ap1%3Atea/p1"))).toBe("skills");
    expect(entryOf(parseRoute("#/connectors/c1"))).toBe("connectors");
    expect(entryOf(parseRoute("#/workspaces/w1"))).toBe("workspaces");
    expect(entryOf(parseRoute("#/settings"))).toBeNull();
    expect(entryOf(parseRoute("#/c/1"))).toBeUndefined();
  });
});
