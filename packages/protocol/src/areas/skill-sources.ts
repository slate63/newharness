import { z } from "zod";
import { SkillScan } from "../entities.ts";
import { type AccessOf, done, id, method, none } from "../method.ts";

const Commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "That is not a full commit id.");
/** One folder of a repository, at one commit. `ref` null: its default branch. `folder` empty: the repository itself. */
const Place = z.object({ /** Of the git host, such as https://github.com. */ address: z.string().max(300), repository: z.string().max(500), ref: z.string().max(300).nullable(), folder: z.string().max(1000), commit: Commit });

export const SkillCategory = z.enum(["writing", "thinking", "learning", "design", "coding"]);
export type SkillCategory = z.infer<typeof SkillCategory>;
/** A skill of the list that ships with the app, `skills/picked.json`. It names one exact commit and holds no text of the skill itself. */
export const PickedSkill = Place.omit({ ref: true }).extend({
  name: z.string().max(64), /** One sentence, written for this list. */ text: z.string().max(300), category: SkillCategory, licence: z.string().max(100), tokens: z.number().int(),
  /** The day this commit was read, as 2026-12-24. */ checked: z.iso.date(), notes: z.array(z.string().max(100)).max(5),
});
export type PickedSkill = z.infer<typeof PickedSkill>;
/** A skill in a repository. With a `problem` it cannot be added. */
export const FoundSkill = z.object({ folder: z.string(), name: z.string(), description: z.string(), licence: z.string(), tokens: z.number().int(), problem: z.string() });
export type FoundSkill = z.infer<typeof FoundSkill>;
export const OpenedRepository = Place.extend({ /** To open it again. */ url: z.string(), skills: z.array(FoundSkill), readAt: z.string() });
export type OpenedRepository = z.infer<typeof OpenedRepository>;
/** A repository that a person keeps to look for skills in, as it was when they last read it. */
export const SkillSource = OpenedRepository.extend({ id, version: z.number().int() });
export type SkillSource = z.infer<typeof SkillSource>;

export const skillSourcesMethods = {
  /** Asks nobody. `closed`: hosts of the list that members cannot reach yet. */
  "skillSources.picked": method(none, z.object({ offline: z.boolean(), closed: z.array(z.string()), skills: z.array(PickedSkill.extend({ added: z.boolean() })) })),
  "skillSources.list": method(none, z.array(SkillSource)),
  /** Keeps a repository that was opened, or puts what was read now in the place of what was read before. */
  "skillSources.save": method(Place, SkillSource),
  "skillSources.delete": method(z.object({ id }), done),
  /** Fetches the newest commit of an address and lists its skills. */
  "skillSources.open": method(z.object({ address: z.string().max(2000) }), OpenedRepository),
  /** Deletes the fetched copy. Without this it is deleted after an hour. */
  "skillSources.close": method(none, done),
  /** Shows one skill before it is added, as for an upload. `newest`: what its author has now instead of the version on our list. */
  "skillSources.stage": method(z.discriminatedUnion("from", [
    z.object({ from: z.literal("picked"), name: z.string().max(64), newest: z.boolean() }),
    Place.extend({ from: z.literal("repository") }),
    /** A newer version of a skill that was fetched before. */
    z.object({ from: z.literal("installed"), skillId: z.string().max(200), newest: z.boolean() }),
  ]), SkillScan),
  /** Asks the git hosts about every fetched skill, and marks those that have a newer version. Changes no skill. */
  "skillSources.newer": method(none, z.object({ checked: z.number().int(), newer: z.number().int(), problems: z.array(z.object({ name: z.string(), text: z.string() })) })),
};
/** Only a signed-in page can use them: neither an API key nor the model finds or adds skills of others. */
export const skillSourcesAccess = {
  "skillSources.picked": "browser", "skillSources.list": "browser", "skillSources.save": "browser", "skillSources.delete": "browser",
  "skillSources.open": "browser", "skillSources.close": "browser", "skillSources.stage": "browser", "skillSources.newer": "browser",
} as const satisfies AccessOf<typeof skillSourcesMethods>;
export const skillSourcesEvents = [z.object({ type: z.literal("skillSources.changed") })] as const;
