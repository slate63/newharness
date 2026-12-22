import type { ActiveSkill, Skill } from "@newharness/protocol";
import { chosenSkill, startWith, withoutSkill } from "../skills/slash.ts";
import { attempt, call } from "../state/calls.ts";
import { useSkillList } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { ActionButton } from "../ui/parts.tsx";
import type { EventOf } from "./history.ts";

const words = strings.skills;

/** Sends the last message again with another skill, in place of `replaced` if there is one. */
export const startAnother = (id: string, list: Skill[], last: EventOf<"user"> | null, name: string, replaced?: ActiveSkill): Promise<unknown> =>
  attempt(async () => {
    if (!last) return;
    if (replaced) await call("conversations.dismissSkill", { id, skillId: replaced.id });
    // Whatever skill began the message is taken off, so its text reaches the new one unchanged.
    const typed = chosenSkill(list, last.body.text)?.skill.name;
    const attachments = last.body.attachments.map((file) => file.id);
    await call("conversations.send", { id, text: startWith(name, withoutSkill(last.body.text, last.body.skill ?? typed)), ...(attachments.length > 0 && { attachments }) });
  });

/** The skills that would have fitted the last message, when the conversation follows none. Those it follows are in the context meter. */
export function SkillBar({ id, projectId, active, suggested, last, busy }: { id: string; projectId: string | null; active: ActiveSkill[]; suggested: string[]; last: EventOf<"user"> | null; busy: boolean }) {
  const list = useSkillList(projectId) ?? [];
  const names = active.length === 0 && !busy && last ? suggested.slice(0, 3) : [];
  if (names.length === 0) return null;
  return (
    <div className="skill-bar">
      <span className="help">{words.suggested}</span>
      {names.map((name) => <ActionButton key={name} small icon="skill" aria-label={words.start(name)} hint={words.start(name)} action={() => startAnother(id, list, last, name)}>{name}</ActionButton>)}
    </div>
  );
}
