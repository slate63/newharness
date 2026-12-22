import type { ActiveSkill, ContextUse } from "@newharness/protocol";

type Texts = ContextUse["skills"];
export type SkillRow = { skill: ActiveSkill; tokens: number | undefined };

/** Whether the assistant follows it now. A retired one belonged to an earlier message, and one that takes no room was started on another branch. */
export const following = ({ skill, tokens }: SkillRow): boolean => !skill.retired && tokens !== 0;

const sized = (skills: ActiveSkill[], texts: Texts): SkillRow[] => skills.map((skill) => ({ skill, tokens: texts?.find((text) => text.name === skill.name)?.tokens }));

export const inForce = (skills: ActiveSkill[], texts: Texts): ActiveSkill[] => sized(skills, texts).filter(following).map(({ skill }) => skill);

/** The skills to show, those in force first. A retired one is only worth a line while its text is still in the window. */
export function listed(skills: ActiveSkill[], texts: Texts): SkillRow[] {
  const rows = sized(skills, texts);
  return [...rows.filter(following), ...rows.filter((row) => !following(row) && !(row.skill.retired && row.tokens === 0))];
}

/** What closed skills still take until the next compaction. */
export const closedRoom = (skills: ActiveSkill[], texts: Texts): number =>
  (texts ?? []).filter((text) => !skills.some((skill) => skill.name === text.name)).reduce((sum, text) => sum + text.tokens, 0);
