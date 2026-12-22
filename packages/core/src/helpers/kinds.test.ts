import { describe, expect, it } from "vitest";
import { type Helper, helperBrief, helperKinds, helperNames, mayUse, writableFiles } from "./kinds.ts";

const helper = (kind: Helper["kind"], files: string[] | null = null): Helper => ({ kind, files, taskId: "t" });

describe("the five kinds", () => {
  it("have only the tools they need", () => {
    const tools = (kind: Helper["kind"]) => [...helperKinds[kind].tools].sort().join();
    expect(tools("scout")).toBe("find,read,search");
    expect(tools("reviewer")).toBe("find,read,search");
    expect(tools("checker")).toBe("find,read,run,search");
    expect(tools("builder")).toBe("activate_skill,call_tool,edit,find,read,run,search,write");
    expect(tools("joiner")).toBe(tools("builder"));
    for (const kind of helperNames) for (const tool of ["delegate", "ask_user", "note"]) expect(mayUse({ parentId: "p", helper: helper(kind) }, tool)).toBe(false);
  });
  it("write only when their kind does, whatever files say", () => {
    for (const kind of ["scout", "checker", "reviewer"] as const) expect(writableFiles({ helper: helper(kind, ["src"]) })).toEqual([]);
    expect(writableFiles({ helper: helper("builder", ["src"]) })).toEqual(["src"]);
    expect(writableFiles({ helper: helper("joiner") })).toBeNull();
    expect(writableFiles({ helper: null })).toBeNull();
  });
  it("give a kind this version does not know nothing at all", () => {
    const strange = { kind: "wizard", files: null, taskId: "t" } as unknown as Helper;
    expect(mayUse({ parentId: "p", helper: strange }, "read")).toBe(false);
    expect(writableFiles({ helper: strange })).toEqual([]);
  });
  it("leave ordinary conversations and helpers from before as they were", () => {
    expect(mayUse({ parentId: null, helper: null }, "delegate")).toBe(true);
    expect(mayUse({ parentId: "p", helper: null }, "delegate")).toBe(false);
    expect(mayUse({ parentId: "p", helper: null }, "todo")).toBe(true);
  });
  it("say in a short brief what the report must hold, and the real limits", () => {
    for (const kind of helperNames) {
      const text = helperBrief(helper(kind), true);
      expect(text).toContain("Your report must have");
      expect(text.length).toBeLessThan(1800);
    }
    expect(helperBrief(helper("builder", ["src/a.ts"]), true)).toContain("You may change only: /workspace/src/a.ts.");
    expect(helperBrief(helper("builder"), true)).not.toContain("only:");
    const many = Array.from({ length: 100 }, (_, i) => `src/f${i}.ts`);
    for (const file of many) expect(helperBrief(helper("builder", many), true)).toMatch(new RegExp(`/workspace/${file}[,.]`));
    expect(helperBrief(helper("checker"), true)).toContain("read-only");
    expect(helperBrief(helper("checker"), false)).toContain("Nothing was run");
  });
});
