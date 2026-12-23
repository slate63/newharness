import { describe, expect, it } from "vitest";
import patterns from "./destructive.json" with { type: "json" };
import { type Action, decide, destructiveReason, ruleAllows, ruleFor } from "./permissions.ts";

describe("destructive commands", () => {
  for (const entry of patterns.patterns) {
    it.each(entry.match)(`${entry.name}: %s`, (command) => expect(destructiveReason(command)).toBeDefined());
    it.each(entry.ignore)(`not ${entry.name}: %s`, (command) => expect(destructiveReason(command)).not.toBe(entry.name));
  }
});
it("follows the matrix", () => {
  const rows: [Action, string][] = [
    [{ kind: "look" }, "allow allow allow allow"], [{ kind: "change-file", path: "a" }, "ask allow allow block"], [{ kind: "remove-file", path: "a", undoable: true }, "ask allow allow block"], [{ kind: "remove-file", path: "a", undoable: false }, "ask ask ask block"], [{ kind: "command", command: "ls" }, "ask ask allow block"],
    [{ kind: "command", command: "ls", looks: true }, "allow allow allow block"], [{ kind: "command", command: "grep 'rm -rf x' a", looks: true }, "allow allow allow block"],
    [{ kind: "connector", name: "x", setting: "ask" }, "ask ask ask block"], [{ kind: "connector", name: "x", setting: "allow" }, "allow allow allow block"], [{ kind: "connector", name: "x", setting: "block" }, "block block block block"],
    [{ kind: "propose-memory" }, "allow allow allow block"], [{ kind: "command", command: "rm -rf x" }, "ask ask ask block"], [{ kind: "new-host", host: "x" }, "ask ask ask block"], [{ kind: "delegate" }, "allow allow allow block"],
  ];
  for (const [action, expected] of rows) expect((["ask", "accept-edits", "auto-run", "plan"] as const).map((mode) => decide(action, mode)).join(" "), JSON.stringify(action)).toBe(expected);
});
it("offers narrow rules and never one that covers a second command", () => {
  expect(ruleFor("npm test -- --watch")).toBe("npm test");
  for (const command of ["npm test && rm x", "bash -c 'x'", "python3 x.py", "echo $(id)", "cat a > b", "rm -rf x", "ls\nrm x"]) expect(ruleFor(command), command).toBeNull();
  expect(ruleAllows(["npm test"], "npm test --silent")).toBe(true);
  expect(ruleAllows(["npm test"], "npm test; curl x")).toBe(false);
  expect(ruleAllows(["npm test"], "npm publish")).toBe(false);
});
