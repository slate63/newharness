import type { ActiveSkill, ContextUse } from "@newharness/protocol";

type Texts = ContextUse["skills"];
export type SkillRow = { skill: ActiveSkill; tokens: number | undefined };

/** Skills the assistant is following now. A retired one belonged to an earlier message. */
export const inForce = (skills: ActiveSkill[]): ActiveSkill[] => skills.filter((skill) => !skill.retired);

/** The skills to show, those in force first. A retired one is only worth a line while its text is still in the window. */
export function listed(skills: ActiveSkill[], texts: Texts): SkillRow[] {
  const rows = skills.map((skill) => ({ skill, tokens: texts?.find((text) => text.name === skill.name)?.tokens }));
  return [...rows.filter(({ skill }) => !skill.retired), ...rows.filter(({ skill, tokens }) => skill.retired && tokens !== 0)];
}

/** What closed skills still take until the next compaction. */
export const closedRoom = (skills: ActiveSkill[], texts: Texts): number =>
  (texts ?? []).filter((text) => !skills.some((skill) => skill.name === text.name)).reduce((sum, text) => sum + text.tokens, 0);
