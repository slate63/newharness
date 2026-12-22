import type { ActiveSkill } from "@newharness/protocol";
import { chosenSkill, startable, startWith, withoutSkill } from "../skills/slash.ts";
import { attempt, call } from "../state/calls.ts";
import { useSkillList } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { IconButton } from "../ui/button.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import type { EventOf } from "./history.ts";

const words = strings.skills;

/** Which skills the conversation is following, each with a way out, and the ones that would have fitted when it follows none. */
export function SkillBar({ id, projectId, active, suggested, last, busy }: { id: string; projectId: string | null; active: ActiveSkill[]; suggested: string[]; last: EventOf<"user"> | null; busy: boolean }) {
  const list = useSkillList(projectId) ?? [];
  const blocked = busy ? strings.chat.busy : null;
  const dismiss = (skillId: string): Promise<unknown> => call("conversations.dismissSkill", { id, skillId });
  const startAnother = (name: string, replaced?: ActiveSkill): Promise<unknown> =>
    attempt(async () => {
      if (!last) return;
      if (replaced) await dismiss(replaced.id);
      // Whatever skill began the message is taken off, so its text reaches the new one unchanged.
      const typed = chosenSkill(list, last.body.text)?.skill.name;
      const attachments = last.body.attachments.map((file) => file.id);
      await call("conversations.send", { id, text: startWith(name, withoutSkill(last.body.text, last.body.skill ?? typed)), ...(attachments.length > 0 && { attachments }) });
    });
  const others = startable(list).filter((skill) => !active.some((each) => each.name === skill.name));
  const names = active.length === 0 && !busy && last ? suggested.slice(0, 3) : [];
  if (active.length === 0 && names.length === 0) return null;
  return (
    <div className="skill-bar">
      {active.map((skill) => (
        <span key={skill.id} className="skill-chip" role="group" aria-label={words.chip(skill.name)}>
          <Icon name="skill" size={14} /><span className="chip-name">{words.chip(skill.name)}</span>
          <Popover menu label={words.switchLabel(skill.name)} button={{ look: "quiet", small: true, needsServer: true, blocked, "aria-label": words.switchLabel(skill.name), children: words.switch }}>
            {(close) => (
              <>
                <p className="menu-group"><small>{others.length > 0 ? words.switchHelp : words.noOthers}</small></p>
                {others.map((other) => <MenuItem key={other.id} onSelect={() => { close(); void startAnother(other.name, skill); }}>{other.name}<small>{other.description.slice(0, 120)}</small></MenuItem>)}
              </>
            )}
          </Popover>
          <IconButton small icon="close" label={words.dismiss(skill.name)} needsServer onClick={() => void attempt(() => dismiss(skill.id))} />
        </span>
      ))}
      {names.length > 0 && <span className="help">{words.suggested}</span>}
      {names.map((name) => <ActionButton key={name} small icon="skill" aria-label={words.start(name)} hint={words.start(name)} action={() => startAnother(name)}>{name}</ActionButton>)}
    </div>
  );
}
