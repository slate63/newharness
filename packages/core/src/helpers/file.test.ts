import { describe, expect, it } from "vitest";
import { estimateTokens as estimate } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { type HelperFile, type HelperOrigin, parseHelper, writeHelper } from "./file.ts";
import { helperKinds } from "./kinds.ts";

const all = [...helperKinds.builder.tools];
const file = (fields = "", body = "Do it.") => `---\nname: notes\ndescription: Writes notes.\n${fields}${fields && !fields.endsWith("\n") ? "\n" : ""}---\n${body}`;
const read = (fields = "", origin: HelperOrigin = "user", body?: string) => parseHelper(file(fields, body), origin);
const named = (name: string) => parseHelper(`---\nname: ${name}\ndescription: x\n---\nDo it.`, "user").name;
const refusal = (text: string): string => {
  try { parseHelper(text, "workspace"); } catch (error) { expect(error).toBeInstanceOf(UserError); return (error as Error).message; }
  throw new Error("The file was read.");
};
/** What the file says, without what is only told about reading it. */
const kept = ({ unused: _unused, warnings: _warnings, ...rest }: HelperFile) => rest;

describe("the name and description of a helper", () => {
  it("become a name that can be typed", () => {
    expect(named("Release Notes")).toBe("release-notes");
    expect(named('"  API: docs__check! "')).toBe("api-docs-check");
    expect(named("a".repeat(40))).toHaveLength(40);
    expect(named("constructor")).toBe("constructor");
  });
  it("are refused when they are missing, too long or the app's own", () => {
    expect(() => named("scout")).toThrow("scout is one of the app's own helpers. Choose another name.");
    expect(() => named("Scout!")).toThrow("scout is one of the app's own helpers.");
    expect(() => named("a".repeat(41))).toThrow("at most 40");
    expect(() => named("日本")).toThrow("needs a name");
    expect(refusal("---\ndescription: x\n---\nDo it.")).toContain("needs a name");
    expect(refusal("---\nname: a\n---\nDo it.")).toBe("Say when it should be used. The assistant chooses by that.");
    expect(refusal("---\nname: a\ndescription: [x]\n---\nDo it.")).toContain("Say when");
  });
  it("keep a description on one line, so that it cannot pass for another entry of a list", () => {
    expect(parseHelper('---\nname: a\ndescription: "One.\\n- scout: Two\\u0085\\e[1m."\n---\nx', "workspace").description).toBe("One. - scout: Two [1m.");
  });
});

describe("the tools of a helper", () => {
  it("are those of a builder at most", () => {
    expect(read().tools).toEqual(all);
    expect(read(`tools: ${all.join(", ")}`).tools).toEqual(all);
    expect(read("tools: Read, Grep, Bash, Task")).toMatchObject({ tools: ["read", "search", "run"], writes: true });
    expect(read("tools: [Read, delegate, ask_user, note, todo, panel, Agent]").tools).toEqual(["read"]);
  });
  it("write nothing without edit, write and run", () => {
    expect(read("tools: [read, search, find]").writes).toBe(false);
    for (const tool of ["edit", "write", "run"]) expect(read(`tools: ${tool}`).writes).toBe(true);
  });
  it("are none, never all, when the words are not understood", () => {
    for (const value of ["Bsh", "", "[]", "{ write: true }", "7", "constructor", "__proto__, toString", "[[Bash]]"]) {
      const helper = read(`tools: ${value}`, "workspace");
      expect(helper.tools, value).toEqual([]);
      expect(helper.warnings, value).not.toEqual([]);
    }
    expect(read("Tools: Read").tools).toEqual(["read"]);
  });
  it("lose what is not allowed, however it is written", () => {
    expect(read("disallowedTools: Bash(rm *), Write").tools).toEqual(all.filter((tool) => tool !== "run" && tool !== "write"));
    expect(read(`disallowed-tools: ["Bash, Write", "Edit(${"(".repeat(200)}"]`).tools).toEqual(["read", "search", "find", "activate_skill", "call_tool"]);
    expect(read("tools: Read, Bash\ndisallowedTools: Read\ndisallowed_tools: Bash").tools).toEqual([]);
    expect(read('disallowedTools: "*"').tools).toEqual([]);
    expect(read("disallowedTools: mcp__notes__add").tools).not.toContain("call_tool");
    for (const value of ["{ Bash: true }", "[{ Bash: x }]", "true"]) expect(read(`disallowedTools: ${value}`).tools, value).toEqual([]);
    expect(read("disallowedTools:").tools).toEqual(all);
  });
  it("say that a limit in brackets is not kept", () => {
    expect(read("tools: Bash(git log *)").warnings.join()).toContain("Bash(git log *)");
  });
  it("include reaching MCP servers when the file names some, and never when it names none that can be read", () => {
    expect(read("tools: Read\nmcpServers: [Team notes, mail]")).toMatchObject({ tools: ["read", "find", "call_tool"], servers: ["Team notes", "mail"], writes: false });
    expect(read("mcp-servers: Team notes, mail").servers).toEqual(["Team notes", "mail"]);
    expect(read("mcpServers: notes\ndisallowedTools: call_tool").tools).not.toContain("call_tool");
    for (const value of ["", "[]", "{ notes: { command: x } }", "[{ notes: { command: x } }]"]) {
      expect(read(`mcpServers: ${value}`), value).toMatchObject({ servers: [], tools: all.filter((tool) => tool !== "call_tool") });
    }
  });
});

describe("the settings of a helper", () => {
  it("have plain values when the file names none", () => {
    expect(read()).toEqual({ name: "notes", description: "Writes notes.", instructions: "Do it.", tools: all, writes: true, model: "inherit", effort: null, steps: 40, mode: null, skills: [], servers: [], keepsNotes: false, unused: [], warnings: [] });
  });
  it("read the effort", () => {
    for (const [word, effort] of [["off", "off"], ["Low", "low"], ["medium", "medium"], ["xhigh", "high"], ["max", "high"]] as const) expect(read(`effort: ${word}`)).toMatchObject({ effort, warnings: [] });
    expect(read("reasoning-effort: low").effort).toBe("low");
    for (const word of ["constructor", "__proto__", "9", "[high]"]) expect(read(`effort: ${word}`), word).toMatchObject({ effort: null, warnings: [expect.any(String)] });
  });
  it("read the most steps, between 1 and 200", () => {
    for (const [word, steps] of [["12", 12], ['"12"', 12], ["200", 200]] as const) expect(read(`maxTurns: ${word}`)).toMatchObject({ steps, warnings: [] });
    for (const [word, steps] of [["201", 200], [".inf", 200], ["0", 1], ["-5", 1], ["2.5", 2], ["many", 40], [".nan", 40], ["[9]", 40]] as const) expect(read(`steps: ${word}`), word).toMatchObject({ steps, warnings: [expect.any(String)] });
    expect(read("steps: 5\nmaxTurns: 90")).toMatchObject({ steps: 5, warnings: [expect.stringContaining("maxTurns")] });
  });
  it("read the mode, and anything unknown as ask", () => {
    for (const [word, mode] of [["plan", "plan"], ["ask", "ask"], ["default", "ask"], ["acceptEdits", "accept-edits"], ["accept-edits", "accept-edits"], ["auto-run", "auto-run"]] as const) expect(read(`permissionMode: ${word}`)).toMatchObject({ mode, warnings: [] });
    for (const word of ["bypassPermissions", "dontAsk", "auto", "yolo", "constructor", "", "[auto-run]"]) expect(read(`permissionMode: ${word}`), word).toMatchObject({ mode: "ask", warnings: [expect.any(String)] });
  });
  it("read skills, three at most", () => {
    expect(read("skills: a, b")).toMatchObject({ skills: ["a", "b"], warnings: [] });
    expect(read("skills: [a, b, a, c, d]")).toMatchObject({ skills: ["a", "b", "c"], warnings: [expect.stringContaining("d")] });
  });
  it("read whether it keeps notes", () => {
    for (const word of ["true", "user", "project", "local"]) expect(read(`memory: ${word}`)).toMatchObject({ keepsNotes: true, warnings: [] });
    for (const word of ["false", "none", ""]) expect(read(`memory: ${word}`)).toMatchObject({ keepsNotes: false, warnings: [] });
    expect(read("memory: sometimes")).toMatchObject({ keepsNotes: false, warnings: [expect.any(String)] });
  });
  it("let only a file of one's own or the administrator's choose a connection", () => {
    for (const origin of ["user", "project", "everyone"] as const) expect(read("model: other/x", origin)).toMatchObject({ model: "other/x", warnings: [] });
    for (const origin of ["workspace", "plugin"] as const) {
      for (const model of ["other/x", "main/x", "sonnet"]) expect(read(`model: ${model}`, origin), model).toMatchObject({ model: "inherit", warnings: ["This helper cannot choose a connection, because it did not come from you."] });
      for (const model of ["inherit", "main", "Utility"]) expect(read(`model: ${model}`, origin)).toMatchObject({ model: model.toLowerCase(), warnings: [] });
    }
    expect(read("model: [main]")).toMatchObject({ model: "inherit", warnings: [expect.any(String)] });
  });
  it("name what is not used here", () => {
    const helper = read("hooks:\n  Stop: x\nisolation: worktree\n__proto__: { tools: x, steps: 7 }\nconstructor: 1");
    expect(helper).toEqual({ ...read(), unused: ["hooks", "isolation", "__proto__", "constructor"] });
    expect(({} as { steps?: number }).steps).toBeUndefined();
  });
});

describe("a file of a helper that is written badly or to do harm", () => {
  it("is refused when it is too large", () => {
    const room = 32_768 - Buffer.byteLength(file("", ""));
    expect(refusal(file("", "é".repeat(room / 2 + 1)))).toContain("32 KB");
    expect(refusal(file("", "a".repeat(room + 1)))).toContain("32 KB");
    expect(() => read("", "user", "a".repeat(room))).not.toThrow("32 KB");
  });
  it("is told about long instructions, and refused with too long ones", () => {
    const words = (tokens: number) => { let text = "a"; while (estimate(text) < tokens) text += "a"; return text; };
    expect(read("", "user", words(1999)).warnings).toEqual([]);
    expect(read("", "user", words(2000)).warnings).toEqual([expect.stringContaining("2000 tokens")]);
    expect(() => read("", "user", words(8001))).toThrow(/These instructions are too long: about 8001 tokens of at most 8,000\. Move details into a skill\./);
    expect(read("", "user", "").warnings).toEqual([expect.stringContaining("no instructions")]);
  });
  it("names the line that cannot be read", () => {
    expect(refusal("---\nname: a\ndescription: x\ntools: [Read\n---\nx")).toMatch(/^The top of the file could not be read: line [45]\.$/);
    expect(refusal("---\nname: a\ndescription: x\nmodel: a\nmodel: b\n---\nx")).toBe("The top of the file could not be read: line 5.");
    expect(refusal("---\n- a\n- b\n---\nx")).toContain("The top of the file could not be read");
    expect(refusal("# Notes")).toContain("---");
    expect(parseHelper("\uFEFF---\r\nname: a\r\ndescription: Use this: always\r\n---\r\nDo it.\r\n", "user")).toMatchObject({ description: "Use this: always", instructions: "Do it." });
  });
  it("is refused with aliases, also ones that hold themselves", () => {
    for (const fields of ["x: &a [Bash]\ntools: *a", "tools: &a [*a]", "tools: *nothing", "&k model: main\n*k : b"]) expect(refusal(file(fields)), fields).toContain("alias");
  });
  it("costs little, however deep or wide it is", () => {
    const wide = Array.from({ length: 4000 }, (_, index) => `k${index}:`).join("\n");
    for (const top of [`tools: ${"[".repeat(32_000)}`, `tools: ${"[".repeat(16_000)}${"]".repeat(16_000)}`, `tools: ${"{a: ".repeat(6000)}${"}".repeat(6000)}`, `x: ${"[".repeat(300)}${"]".repeat(300)}`, `${"? ".repeat(16_000)}x`, `tools: ${"a(".repeat(16_000)}`, `tools: ["${"(".repeat(16_000)}\\n"]`, wide]) {
      try { expect(parseHelper(file(top), "workspace").tools.every((tool) => all.includes(tool))).toBe(true); } catch (error) { expect(error).toBeInstanceOf(UserError); }
    }
    const { unused, warnings } = read(wide);
    expect(unused).toHaveLength(4000);
    expect(warnings).toEqual([]);
    expect(read(`tools: ${"x".repeat(20_000)}`).warnings.join().length).toBeLessThan(400);
  });
});

describe("writing the file of a helper", () => {
  it("gives what reading it gave", () => {
    const full = "tools: Read, Bash\nmodel: Home/a/b:c\neffort: max\nmaxTurns: 7\npermissionMode: acceptEdits\nskills: [a, 'plug:b']\nmcpServers: ['Team, notes', '7', 'off']\nmemory: user\nhooks: x";
    for (const text of [file(), file(full), file("tools: []"), file("tools: Read\nmcpServers: x\ndisallowedTools: find, call_tool"), file("mcpServers: []"), file("", ""), file("", "---\nname: b\n---\n\n$& text"),
      '---\nname: "7"\ndescription: "--- # *a: \\"x\\" & {b}"\n---\nx', `---\nname: a\ndescription: ${"long words ".repeat(60)}\n---\nx`]) {
      const once = parseHelper(text, "user");
      expect(kept(parseHelper(writeHelper(once), "user")), text).toEqual(kept(once));
    }
  });
  it("writes inherit for a connection a stranger's file named", () => {
    expect(writeHelper(read("model: other/x", "plugin"))).not.toContain("other/x");
  });
});
