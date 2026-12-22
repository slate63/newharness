import type { ConversationEvent } from "@newharness/protocol";
import type { EventOf, PrefixBody } from "./store.ts";
import { estimateTokens } from "./tokens.ts";

/** `closed`: the model was told after the text to stop following it. */
export type SkillText = { name: string; tokens: number; closed: boolean };

/** Names the part of the background that carries a skill across a compaction. */
export const skillPart = "Skill: ";

export const closedNotice = (name: string): EventOf<"notice">["body"] => ({ label: `dismissed:${name}`, text: `The user dismissed the skill "${name}". Stop following it.` });

/** The skills whose instructions the model has in its window: carried over in the background, or in the history since. */
export function skillTexts(path: readonly ConversationEvent[], prefixId: string, body: PrefixBody, model: string): SkillText[] {
  const found = new Map<string, SkillText>();
  const add = (name: string, tokens: number) => { found.set(name, { name, tokens: (found.get(name)?.tokens ?? 0) + tokens, closed: false }); };
  for (const part of body.parts) if (part.name.startsWith(skillPart)) add(part.name.slice(skillPart.length), part.tokens);
  for (const event of path.slice(path.findIndex((entry) => entry.id === (body.since ?? prefixId)) + 1)) {
    if (event.kind === "tool" && event.body.name === "activate_skill") {
      const { skill, forked } = (event.body.detail ?? {}) as { skill?: string; forked?: boolean };
      // Of one that a helper did there is only the report.
      if (skill && !forked) add(skill, estimateTokens(event.body.text, model));
    }
    if (event.kind !== "notice") continue;
    const [kind, name = ""] = event.body.label.split(/:(.*)/s);
    if (kind === "skill") add(name, estimateTokens(event.body.text, model));
    const text = kind === "dismissed" ? found.get(name) : undefined;
    if (text) text.closed = true;
  }
  return [...found.values()];
}
