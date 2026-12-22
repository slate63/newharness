import { describe, expect, it } from "vitest";
import { closedRoom, inForce, listed } from "./skills-in-context.ts";

const skill = (name: string, retired = false) => ({ id: `user:${name}`, name, by: "user" as const, ...(retired && { retired }) });

describe("skills in the context popover", () => {
  it("puts skills in force first and drops an earlier one once its text is gone", () => {
    const skills = [skill("old", true), skill("gone", true), skill("now")];
    const texts = [{ name: "old", tokens: 40 }, { name: "gone", tokens: 0 }, { name: "now", tokens: 90 }];
    expect(inForce(skills, texts).map(({ name }) => name)).toEqual(["now"]);
    expect(listed(skills, texts).map((row) => [row.skill.name, row.tokens])).toEqual([["now", 90], ["old", 40]]);
  });
  it("does not count a skill that is not in the window of this branch, but still lists it", () => {
    const skills = [skill("elsewhere"), skill("now")];
    const texts = [{ name: "now", tokens: 90 }, { name: "elsewhere", tokens: 0 }];
    expect(inForce(skills, texts).map(({ name }) => name)).toEqual(["now"]);
    expect(listed(skills, texts).map((row) => row.skill.name)).toEqual(["now", "elsewhere"]);
    expect(inForce(skills, undefined)).toHaveLength(2);
  });
  it("claims no size when the server has not given one", () => {
    expect(listed([skill("now")], undefined)).toEqual([{ skill: skill("now"), tokens: undefined }]);
    expect(closedRoom([], undefined)).toBe(0);
  });
  it("counts what closed skills still take", () => {
    expect(closedRoom([skill("now")], [{ name: "now", tokens: 90 }, { name: "closed", tokens: 40 }, { name: "other", tokens: 5 }])).toBe(45);
  });
});
