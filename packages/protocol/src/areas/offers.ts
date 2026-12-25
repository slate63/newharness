import { z } from "zod";
import { type AccessOf, done, id, method, none } from "../method.ts";

/** A copy of a helper or a skill that somebody offers to the others on this server. */
export const Offer = z.object({
  id, kind: z.enum(["helper", "skill"]), name: z.string(), about: z.string(), /** The name of who offers it. */ by: z.string(), mine: z.boolean(),
  /** An administrator offers it to everybody. It is there also while sharing is off. */ forAll: z.boolean(),
  hash: z.string(), updatedAt: z.string(), /** This person has a copy of it. */ added: z.boolean(),
});
export type Offer = z.infer<typeof Offer>;
/** A file of an offered skill. A text is null for a file that is no text or too long to show, and for one that is gone. `diff` leads there from the person's copy. */
export const OfferedFile = z.object({ path: z.string(), text: z.string().nullable(), diff: z.string(), change: z.enum(["new", "changed", "removed", "same"]) });
export type OfferedFile = z.infer<typeof OfferedFile>;

export const offersMethods = {
  /** The person's own, and those of others that they can add. */
  "offers.list": method(none, z.array(Offer)),
  /**
   * What adding it would give: the file of a helper, or the `SKILL.md` and all other files of a skill. `diff` leads there from the copy that the person has,
   * and is empty without one, when nothing differs and when too much does. The hash is that of this very content.
   */
  "offers.read": method(z.object({ id }), z.object({ text: z.string(), diff: z.string(), files: z.array(OfferedFile), warnings: z.array(z.string()), hash: z.string() })),
  /** Offers a copy of what it is now. Offering it again puts the new content in place of the old. */
  "offers.save": method(z.object({ kind: z.enum(["helper", "skill"]), id: z.string().min(1).max(200), forAll: z.boolean() }), Offer),
  "offers.withdraw": method(z.object({ id }), done),
  /** Adds a copy, or puts the newer version in place of the one the person has. The hash is that of what they were shown. */
  "offers.add": method(z.object({ id, hash: z.string().max(100) }), done),
};
export const offersAccess = {
  "offers.list": "read", "offers.read": "read", "offers.save": "browser", "offers.withdraw": "browser", "offers.add": "change",
} as const satisfies AccessOf<typeof offersMethods>;
export const offersEvents = [z.object({ type: z.literal("offers.changed") })] as const;
