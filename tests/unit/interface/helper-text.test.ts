import { describe, expect, it } from "vitest";
import { type HelperFields, instructionsIn, withFields } from "../../../apps/web/src/helpers/helper-text.ts";
import { type HelperFile, parseHelper } from "../../../packages/core/src/helpers/file.ts";

/** What the form shows for a file, as the server reads it. */
const fieldsOf = (text: string, file: HelperFile = parseHelper(text, "user")): HelperFields => ({
  name: file.name, description: file.description, tools: file.tools, model: file.model, effort: file.effort, steps: file.steps, keepsNotes: file.keepsNotes, instructions: instructionsIn(text),
});
/** Changes a file in the form, and reads what comes out as the server does. */
function change(text: string, changes: Partial<HelperFields>): { text: string; file: HelperFile } {
  const before = fieldsOf(text);
  const next = withFields(text, before, { ...before, ...changes }, parseHelper(text, "user").servers);
  return { text: next, file: parseHelper(next, "user") };
}
const fresh: HelperFields = { name: "release-notes", description: "To write release notes", tools: ["read", "search", "find"], model: "inherit", effort: null, steps: 40, keepsNotes: false, instructions: "Be brief." };
const full = "---\n# Kept by the team\nname: Docs Check\ndescription: Checks: the docs\ntools:\n- Read\n- Grep\ncolor: blue\nhooks:\n  Stop:\n    - name: x\nmax-turns: 7\nsteps: 9\n---\n\nRead it.\n---\nname: no\n";

describe("the file that the form writes", () => {
  it("holds a new helper, and says nothing that goes without saying", () => {
    const text = withFields("", null, fresh, []);
    expect(text).toBe('---\nname: release-notes\ndescription: "To write release notes"\ntools: [read, search, find]\n---\n\nBe brief.\n');
    expect(fieldsOf(text)).toEqual(fresh);
  });

  it.each<[string, Partial<HelperFields>]>([
    ["signs that mean something in YAML", { description: 'A "quoted": # word, *star & {brace} \\ back', instructions: "---\nname: x\n---" }],
    ["a name that YAML takes for something else", { name: "null" }], ["a name of digits", { name: "007" }],
    ["every setting", { tools: ["read", "run"], model: "My: place/qwen3:8b", effort: "off", steps: 12, keepsNotes: true }],
    ["no tools", { tools: [] }],
  ])("is read back the same with %s", (_what, changes) => {
    const wanted = { ...fresh, ...changes };
    expect(fieldsOf(withFields("", null, wanted, []))).toEqual(wanted);
  });

  it("stays as it was, to the last sign, when nothing changed", () => {
    for (const text of [full, full.replaceAll("\n", "\r\n"), `\uFEFF${full}`]) expect(change(text, {}).text).toBe(text);
  });

  it("keeps comments and keys that are not used here when something else changes", () => {
    const { text, file } = change(full, { description: "Looks at the docs", tools: ["read", "edit"], steps: 20 });
    expect(text).toBe('---\n# Kept by the team\nname: Docs Check\ndescription: "Looks at the docs"\ntools: [read, edit]\ncolor: blue\nhooks:\n  Stop:\n    - name: x\nmax-turns: 20\n---\n\nRead it.\n---\nname: no\n');
    expect(file).toMatchObject({ name: "docs-check", steps: 20, tools: ["read", "edit"], unused: ["color", "hooks"], warnings: [] });
  });

  it("changes the instructions alone, with the line ends of the file", () => {
    const { text, file } = change(full.replaceAll("\n", "\r\n"), { name: "other", instructions: "One.\nTwo." });
    expect(file).toMatchObject({ name: "other", instructions: "One.\r\nTwo.", description: "Checks: the docs", steps: 7 });
    expect(text.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
  });

  it("takes back what is as usual, whatever the key is called", () => {
    const text = '---\nname: a\ndescription: >-\n  Two\n  lines\n"model": main\nreasoning-effort: high\nmemory: user\n---\nGo';
    const { text: next, file } = change(text, { model: "inherit", effort: null, keepsNotes: false });
    expect(next).toBe("---\nname: a\ndescription: >-\n  Two\n  lines\n---\nGo");
    expect(file).toMatchObject({ description: "Two lines", model: "inherit", effort: null, keepsNotes: false });
  });

  it("gives the tools that were ticked and no others, whatever the file held back or allowed before", () => {
    const text = "---\nname: a\ndescription: b\ndisallowedTools: [Write]\nmcpServers: [notes]\n---\nGo";
    expect(parseHelper(text, "user").tools).toContain("call_tool");
    expect(change(text, { tools: ["read", "write"] }).file).toMatchObject({ tools: ["read", "write"], servers: ["notes"] });
    expect(change(text, { tools: ["read", "find", "call_tool"] }).file.tools).toEqual(["read", "find", "call_tool"]);
  });
});
