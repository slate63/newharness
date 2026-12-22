import type { Skill } from "@newharness/protocol";

/** Skills a person can start by typing `/name`: switched on, not hidden behind another of the same name, and open to people. */
export const startable = (skills: Skill[]): Skill[] => skills.filter((skill) => skill.enabled && !skill.shadowedBy && skill.userMayActivate);

/** What has been typed after the slash while the name is still being written, or null when this is not a command. */
export const slashQuery = (text: string): string | null => /^\/([\w:-]*)$/.exec(text)?.[1]?.toLowerCase() ?? null;

/** The skill a half-written message would start, once its name is complete and followed by a space. */
export function chosenSkill(skills: Skill[], text: string): { skill: Skill; bare: boolean } | null {
  const match = /^\/([\w:-]+)\s([\s\S]*)$/.exec(text);
  const skill = match && startable(skills).find((each) => each.name === match[1]);
  return skill ? { skill, bare: match[2]?.trim() === "" } : null;
}

/** The message without the skill that began it, so it can be sent to another one. */
export const withoutSkill = (text: string, skill: string | undefined): string => (skill !== undefined && text.trimStart().startsWith(`/${skill}`) ? text.trimStart().slice(skill.length + 1).trim() : text);
export const startWith = (name: string, text: string): string => `/${name} ${text}`.trimEnd();

/** The folder of a skill draft that a command wrote, or null when it wrote none. Reading an installed skill does not count. */
export function draftFolder(command: string): string | null {
  const writes = />|\btee\b|\bcp\b|\bmv\b|\bwrite|open\(/.test(command);
  const match = /([^\s'"`;|&<>(){}=,]*\/)?SKILL\.md\b/.exec(command);
  if (!writes || !match || match[1]?.startsWith("/skills/")) return null;
  const folder = match[1]?.replace(/\/+$/, "") ?? "";
  if (folder.startsWith("/")) return folder;
  // A relative path starts from the last folder the command moved into.
  const moved = [...command.slice(0, match.index).matchAll(/\bcd\s+["']?([^\s'"`;|&]+)/g)].at(-1)?.[1]?.replace(/\/+$/, "") ?? "";
  if (/[$~*]/.test(folder + moved)) return null;
  return [moved, folder].filter((part) => part && part !== ".").join("/") || ".";
}
