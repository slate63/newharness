import type { ActiveSkill, ContextUse } from "@newharness/protocol";
import { useEffect, useRef } from "react";
import { startable } from "../skills/slash.ts";
import { announce } from "../state/announcer.ts";
import { attempt, call } from "../state/calls.ts";
import { useSkillList } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { formatTokens } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import type { EventOf } from "./history.ts";
import { startAnother } from "./skill-bar.tsx";
import { closedRoom, inForce, listed } from "./skills-in-context.ts";

const words = strings.skills;

/** What the context meter needs to know about the skills of its conversation. */
export type ChatSkills = { active: ActiveSkill[]; projectId: string | null; last: EventOf<"user"> | null };

/** Beside the percentage: how many skills are in force. The button's own name says it in words. */
export function SkillCount({ active }: { active: ActiveSkill[] }) {
  const count = inForce(active).length;
  return count > 0 && <span className="skill-count"><Icon name="skill" size={14} />{count}</span>;
}
export const meterLabel = (label: string, active: ActiveSkill[]): string => {
  const count = inForce(active).length;
  return count > 0 ? `${label}, ${words.following(count)}` : label;
};

/** The skills of this chat, the room each takes in the window, and a way out of each. */
export function SkillSection({ id, skills: { active, projectId, last }, context, busy, close }: { id: string; skills: ChatSkills; context: ContextUse; busy: boolean; close: () => void }) {
  const list = useSkillList(projectId) ?? [];
  const rows = listed(active, context.skills);
  const left = closedRoom(active, context.skills);
  const section = useRef<HTMLElement>(null);
  /** The skill being closed, its place in the list, and the box to fall back on once the list is gone. */
  const closing = useRef<{ skill: ActiveSkill; index: number; box: HTMLElement | null } | null>(null);
  useEffect(() => {
    const closed = closing.current;
    if (!closed || rows.some((row) => row.skill.id === closed.skill.id)) return;
    closing.current = null;
    announce(words.closed(closed.skill.name));
    // The button that was pressed went away with its row. Leave the focus alone if it has moved on since.
    if (document.activeElement !== document.body) return;
    const buttons = section.current?.querySelectorAll<HTMLElement>(".skill-close") ?? [];
    (buttons[Math.min(closed.index, buttons.length - 1)] ?? closed.box)?.focus({ preventScroll: true });
  });
  const dismiss = (skill: ActiveSkill, index: number, box: HTMLElement | null): void => {
    closing.current = { skill, index, box };
    void attempt(async () => {
      try { await call("conversations.dismissSkill", { id, skillId: skill.id }); } catch (error) { closing.current = null; throw error; }
    });
  };
  if (rows.length === 0 && left === 0) return null;
  const others = startable(list).filter((skill) => !active.some((each) => each.name === skill.name));
  return (
    <section className="chat-skills" ref={section} aria-label={words.inChat}>
      {rows.length > 0 && <h3>{words.inChat}</h3>}
      {rows.length > 0 && (
        <ul>
          {rows.map(({ skill, tokens }, index) => (
            <li key={skill.id} className={skill.retired ? "skill-earlier" : undefined}>
              <Icon name="skill" size={16} />
              <span className="skill-what">
                <span className="chip-name" title={skill.name}>{skill.name}</span>
                <small>{[skill.retired && words.earlier, tokens !== undefined && (tokens > 0 ? words.tokens(formatTokens(tokens)) : words.notInWindow)].filter(Boolean).join(". ")}</small>
              </span>
              {!skill.retired && (
                <Popover menu label={words.switchLabel(skill.name)} button={{ look: "quiet", small: true, needsServer: true, blocked: busy ? strings.chat.busy : null, "aria-label": words.switchLabel(skill.name), children: words.switch }}>
                  {() => (
                    <>
                      <p className="menu-group"><small>{others.length > 0 ? words.switchHelp : words.noOthers}</small></p>
                      {others.map((other) => <MenuItem key={other.id} onSelect={() => { close(); void startAnother(id, list, last, other.name, skill); }}>{other.name}<small>{other.description.slice(0, 120)}</small></MenuItem>)}
                    </>
                  )}
                </Popover>
              )}
              <IconButton small icon="close" className="skill-close" label={words.dismiss(skill.name)} needsServer onClick={(event) => dismiss(skill, index, event.currentTarget.closest<HTMLElement>("[popover]"))} />
            </li>
          ))}
        </ul>
      )}
      <p className="help">{left > 0 ? words.closedRoom(formatTokens(left)) : words.closeHelp}</p>
    </section>
  );
}
