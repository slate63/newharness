import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PickedSkill } from "@newharness/protocol";
import { z } from "zod";
import type { Services } from "../server/services.ts";

const known = new Map<string, readonly PickedSkill[]>();
/** The list that ships with the app. It changes only with a new version of the app, so it is read once. */
export function pickedSkills({ config }: Pick<Services, "config">): readonly PickedSkill[] {
  const file = join(config.skillsDir, "picked.json");
  let list = known.get(file);
  if (!list) {
    try { list = z.array(PickedSkill).parse(JSON.parse(readFileSync(file, "utf8"))); } catch (error) {
      // Without the list everything else about skills still works.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") config.log(`The list of picked skills cannot be used: ${String(error)}`);
      list = [];
    }
    known.set(file, list);
  }
  return list;
}
