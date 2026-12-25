/**
 * A real database.
 * @module-tag slow
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Store } from "../storage/database.ts";
import { fillInstructions, loadTimeCommands, mapTools, parseSkill } from "./format.ts";
import { SkillLibrary } from "./library.ts";

const fixtures = join(import.meta.dirname, "../../../../tests/fixtures/skills");
const source = (name: string, extra = "", body = "Do it.") => `---\nname: ${name}\ndescription: Does ${name}.\n${extra}---\n${body}`;
const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])));

describe("reading SKILL.md", () => {
  it("reads every fixture", () => { for (const name of readdirSync(fixtures)) expect(parseSkill(readFileSync(join(fixtures, name, "SKILL.md"), "utf8"), name).warnings, name).toEqual([]); });
  it("reads the optional fields", () => {
    const { header } = parseSkill(source("a", 'allowed-tools: Read Bash(git add *), WebFetch\nwhen_to_use: often\npaths:\n  - "*.ts"\nuser-invocable: false\ndisable-model-invocation: true\ncontext: fork\nmodel: x\n'), "a");
    expect(header).toMatchObject({ allowedTools: ["Read", "Bash(git add *)", "WebFetch"], whenToUse: "often", pathTriggers: ["*.ts"], userMayActivate: false, modelMayActivate: false, separateContext: true, model: "x", unsupported: [] });
    expect(mapTools(header.allowedTools)).toEqual({ mapped: ["read", "run"], missing: [] });
    expect(mapTools(["WebSearch", "WebFetch"])).toEqual({ mapped: ["find", "read"], missing: [] });
    expect(mapTools(["Read", "NotebookEdit"])).toEqual({ mapped: ["read"], missing: ["NotebookEdit"] });
    expect(mapTools(["find", "call_tool", "activate_skill", "note"])).toEqual({ mapped: ["find", "call_tool", "activate_skill", "note"], missing: [] });
    expect(mapTools(["constructor", "__proto__", "toString"])).toEqual({ mapped: [], missing: ["constructor", "__proto__", "toString"] });
  });
  it("takes the helper, model and effort only from a skill that runs apart", () => {
    const fields = "agent: Explore\nmodel: utility\neffort: max\nhooks: x\n";
    expect(parseSkill(source("a", `${fields}context: fork\n`), "a").header).toMatchObject({ agent: "Explore", model: "utility", effort: "max", unsupported: ["hooks"] });
    expect(parseSkill(source("a", fields), "a").header).toMatchObject({ separateContext: false, unsupported: ["model", "hooks", "effort"] });
  });
  it("forgives an unquoted colon, warns about names, and refuses what has no header", () => {
    expect(parseSkill("---\nname: a\ndescription: Use this: always\n---\nx", "a").header.description).toBe("Use this: always");
    expect(parseSkill(source("Bad Name"), "bad").warnings).toHaveLength(2);
    expect(() => parseSkill("# hello", "a")).toThrow(/header/);
  });
  it("fills arguments and folders, and never runs load-time lines unasked", () => {
    expect(fillInstructions("$ARGUMENTS[0]/$1 in ${CLAUDE_SKILL_DIR}: !`id`", { folder: "/skills/a", args: 'x "y z"' })).toBe("x/y z in /skills/a: [not run: id]");
    expect(fillInstructions("Do $ARGUMENTS", { folder: "", args: "$& it" })).toBe("Do $& it");
    expect(fillInstructions("Do it", { folder: "", args: "now" })).toContain("Arguments: now");
    expect(loadTimeCommands("a !`x` b !`y z`")).toEqual(["x", "y z"]);
  });
});

describe("the library", () => {
  const make = () => { const dir = mkdtempSync(join(tmpdir(), "nh-sk-")); return { dir, library: new SkillLibrary(new Store({ kind: "embedded", folder: null, prefix: `t${dir.slice(-6).toLowerCase()}_` }).user("ada"), dir, fixtures) }; };
  it("lists bundled skills, and installs only after the scan is confirmed", () => {
    const { dir, library } = make();
    const bundled = library.list(null).length;
    const scan = library.stageArchive(zip({ "mine/SKILL.md": source("mine", "", "Run !`whoami`"), "mine/scripts/a.py": "print(1)", "mine/notes.md": "x" }), "mine.zip");
    expect(scan).toMatchObject({ name: "mine", scripts: ["scripts/a.py"], loadCommands: ["whoami"], replaces: false });
    expect(library.list(null)).toHaveLength(bundled);
    const skill = library.install(scan.stagingId, null);
    expect(skill).toMatchObject({ source: "user", enabled: true, loadConsent: false });
    expect(() => library.install(scan.stagingId, null)).toThrow(/expired/);
    library.uninstall(skill.id);
    expect(existsSync(join(dir, "skills/all/mine"))).toBe(false);
  });
  it("puts project skills over the user's, and those over bundled ones, and shows what is shadowed", () => {
    const { library } = make();
    const add = (project: string | null, text: string) => library.install(library.stageArchive(zip({ "word-count/SKILL.md": source("word-count", "", text) }), "w.zip").stagingId, project);
    const bundled = library.find(null, "word-count")?.source;
    const user = add(null, "user");
    add("p1", "project");
    expect([bundled, library.find(null, "word-count")?.source, library.find("p1", "word-count")?.source]).toEqual(["bundled", "user", "project"]);
    expect(library.list("p1").filter((s) => s.name === "word-count").map((s) => s.shadowedBy)).toEqual([null, "project", "project"]);
    library.update(user.id, { enabled: false });
    expect(library.find(null, "word-count")?.source).toBe("bundled");
  });
  it("reads a skill again when its file changes, and skips folders without a readable SKILL.md", () => {
    const { dir, library } = make();
    const all = join(dir, "skills/all");
    library.install(library.stageArchive(zip({ "mine/SKILL.md": source("mine", "", "Old.") }), "mine.zip").stagingId, null);
    expect(library.find(null, "mine")?.parsed.instructions).toContain("Old.");
    writeFileSync(join(all, "mine/SKILL.md"), source("mine", "", "New text."));
    mkdirSync(join(all, "empty"));
    mkdirSync(join(all, "odd/SKILL.md"), { recursive: true });
    writeFileSync(join(all, "stray.txt"), "x");
    expect(library.find(null, "mine")?.parsed.instructions).toContain("New text.");
    expect(library.list(null).filter((skill) => skill.source === "user").map((skill) => skill.name)).toEqual(["mine"]);
  });
  it("asks again when an update changes the load-time commands", () => {
    const { library } = make();
    const install = (body: string) => library.install(library.stageArchive(zip({ "c/SKILL.md": source("c", "", body) }), "c.zip").stagingId, null);
    library.update(install("!`date`").id, { loadConsent: true, pinned: true });
    expect(install("New text !`date`")).toMatchObject({ loadConsent: true, pinned: true });
    expect(install("!`rm -rf /`")).toMatchObject({ loadConsent: false });
  });
  it("refuses archives that escape, are not archives, or have no skill", () => {
    const { dir, library } = make();
    expect(() => library.stageArchive(zip({ "a/SKILL.md": source("a"), "a/../../../../evil": "x" }), "a.zip")).toThrow(/unsafe/);
    expect(existsSync(join(dir, "evil"))).toBe(false);
    expect(() => library.stageArchive(strToU8("nope"), "a.zip")).toThrow(/zip/);
    expect(() => library.stageArchive(zip({ "readme.md": "x" }), "a.zip")).toThrow(/SKILL.md/);
    expect(() => library.install("../../x", null)).toThrow(/expired/);
  });
});
