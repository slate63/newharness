import type { Skill } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { rankByName } from "../conversation/composer-tokens.ts";
import { chosenSkill, draftFolder, slashQuery, startable, startWith, withoutSkill } from "./slash.ts";

const skill = (name: string, change: Partial<Skill> = {}): Skill => ({
  id: `user::${name}`, name, description: "", source: "user", projectId: null, enabled: true, pinned: false, shadowedBy: null, licence: "", loadCommands: [], tools: [], missingTools: [], unsupported: [],
  tokens: 1, warnings: [], compatibility: "", argumentHint: "", pathTriggers: [], modelMayActivate: true, userMayActivate: true, separateContext: false, loadConsent: false, ...change,
});

describe("the slash menu", () => {
  it("is open only while the name is being typed", () => {
    expect(["/", "/Pd", "/pdf ", "/usr/bin", " /pdf", "pdf"].map(slashQuery)).toEqual(["", "pd", null, null, null, null]);
  });
  it("lists what can be started, best match first", () => {
    const all = [skill("spreadsheets"), skill("make-pdf"), skill("pdf-files"), skill("notes", { description: "Turn a PDF into notes" }), skill("pdf-off", { enabled: false }), skill("pdf-old", { shadowedBy: "user" }), skill("pdf-model", { userMayActivate: false })];
    expect(rankByName(startable(all), "pdf").map((each) => each.name)).toEqual(["pdf-files", "make-pdf", "notes"]);
  });
  it("knows the chosen skill and whether its input is still missing", () => {
    expect(chosenSkill([skill("tea")], "/tea ")).toMatchObject({ bare: true });
    expect(chosenSkill([skill("tea")], "/tea green")).toMatchObject({ bare: false });
    expect(chosenSkill([skill("tea")], "/coffee x")).toBeNull();
  });
  it("moves a message from one skill to another", () => {
    expect(startWith("pdf", withoutSkill("/tea fill this in", "tea"))).toBe("/pdf fill this in");
    expect(withoutSkill("plain", undefined)).toBe("plain");
  });
});

describe("finding a skill draft", () => {
  it("names the folder the command wrote to", () => {
    expect(draftFolder("mkdir -p tea && cat > tea/SKILL.md <<'E'\nx\nE")).toBe("tea");
    expect(draftFolder("cd drafts/tea && cat > SKILL.md <<'E'\nx\nE")).toBe("drafts/tea");
    expect(draftFolder("tee /workspace/tea/SKILL.md")).toBe("/workspace/tea");
    expect(draftFolder("echo x > ./SKILL.md")).toBe(".");
    expect(draftFolder("python3 -c \"open('tea/SKILL.md','w')\"")).toBe("tea");
  });
  it("ignores reading, installed skills and paths it cannot know", () => {
    for (const command of ["cat tea/SKILL.md", "cat /skills/tea/SKILL.md > out.txt", "cat > $DIR/SKILL.md", "ls > list.txt"]) expect(draftFolder(command)).toBeNull();
  });
});
