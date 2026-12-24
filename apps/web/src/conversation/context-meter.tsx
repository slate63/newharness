import { compactionLevels, type ContextLists, type ContextUse } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { changeDraft } from "../state/drafts.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, useServerBlock } from "../ui/button.tsx";
import { formatShare, formatShort } from "../ui/format.ts";
import { ActionButton } from "../ui/parts.tsx";
import { Popover } from "../ui/popover.tsx";
import type { ChatCommand } from "./chat-command.ts";
import { contextRows, type Kind } from "./context-rows.ts";
import { warning } from "./context-warning.ts";
import { type ChatSkills, meterLabel, SkillCount, SkillSection } from "./skill-section.tsx";

const words = strings.context;

const meterId = (id: string): string => `context-${id}`;
const compact = (id: string, keep = ""): Promise<unknown> => attempt(() => call("conversations.compact", { id, ...(keep && { keep }) }));

/** Runs a command that is about the conversation itself, not a message. `/compact` may say what the summary must keep; `show` tells the person a line. */
export function runCommand(id: string, { name, rest }: ChatCommand, onCompact: () => void, show: (text: string) => void): void {
  if (name === "compact") { onCompact(); void compact(id, rest); }
  else if (name === "goal") goalCommand(id, rest, show);
  else document.getElementById(meterId(id))?.click();
}

/** `/goal` shows the goal, `/goal clear` removes it, and anything else is the new condition. */
function goalCommand(id: string, rest: string, show: (text: string) => void): void {
  const said = strings.goal;
  if (!rest) {
    const conversation = conversations.get().byId[id];
    return show(conversation?.kind === "chat" ? said.agentOnly : conversation?.goal ? said.line(conversation.goal) : said.none);
  }
  // The box is empty by now, so what could not be set goes back into it.
  const giveBack = (): void => changeDraft(id, (draft) => (draft.text ? draft : { ...draft, text: `/goal ${rest}` }));
  if (rest.length > 2000) {
    giveBack();
    return show(said.tooLong);
  }
  void attempt(() => call("conversations.setGoal", { id, goal: rest === "clear" ? null : rest }), (problem) => { giveBack(); show(problem); });
}

/** Says that the window is getting full before anything happens. */
export function ContextWarning({ id, context, busy, onCompact }: { id: string; context: ContextUse; busy: boolean; onCompact: () => void }) {
  const text = warning(context, busy);
  if (!text) return null;
  return (
    <div className="context-warning" role="status">
      <span>{text}</span>
      <ActionButton small blocked={busy ? strings.chat.busy : null} busyLabel={words.compacting} action={() => { onCompact(); return compact(id); }}>{words.compact}</ActionButton>
    </div>
  );
}

/** How full the window is, what fills it, and when it is compacted. */
export function ContextMeter({ id, context, most, busy, onCompact, skills }: { id: string; context: ContextUse; /** What the model could do at most, where its program says. */ most: number | null; busy: boolean; onCompact: () => void; skills: ChatSkills }) {
  const { window, used, trimAt, due } = context;
  const share = window > 0 ? Math.min(1, used / window) : 0;
  const percent = Math.round(share * 100);
  const fullness = due ? "full" : used >= trimAt ? "high" : "low";
  const label = meterLabel(words.label(percent), skills.active, context.skills);
  return (
    <Popover label={words.title} button={{ id: meterId(id), look: "quiet", small: true, className: `meter meter-${fullness}`, "aria-label": label, hint: label, children: <><Ring share={share} />{percent}%<SkillCount active={skills.active} texts={context.skills} /></> }}>
      {(close) => <ContextPanel {...{ id, context, most, busy, skills, close, percent }} full={fullness !== "low"} compactNow={() => { close(); onCompact(); void compact(id); }} />}
    </Popover>
  );
}

function ContextPanel({ id, context, most, busy, skills, close, percent, full, compactNow }: { id: string; context: ContextUse; most: number | null; busy: boolean; skills: ChatSkills; close: () => void; percent: number; full: boolean; compactNow: () => void }) {
  const { window, used, automatic, compactAt, due, assumed } = context;
  const { filled, left } = contextRows(context);
  const lists = useContextLists(id, context);
  const onDemand = lists ? [{ name: words.mcpOnDemand, items: lists.mcpToolsOnDemand }, { name: words.skillsOnDemand, items: lists.skillsOnDemand }].filter(({ items }) => items.length > 0) : [];
  const named = filled.map((row) => ({ ...row, name: words.partNames[row.name] ?? row.name }));
  const room = left ? [...(automatic ? [{ name: words.buffer, kind: "buffer" as const, tokens: left.buffer }] : []), { name: words.free, kind: "free" as const, tokens: left.free }].map((row) => ({ ...row, share: row.tokens / window })) : [];
  return (
    <div className="context">
      <h2>{words.title}</h2>
      <div className="usage">
        <p className="usage-head"><span className={full ? "usage-full" : undefined}>{words.used(percent)}</span><span>{words.of(formatShort(used), `${assumed ? "~" : ""}${formatShort(window)}`)}</span></p>
        <div className="usage-bar" role="img" aria-label={words.bar(named.map((row) => `${row.name} ${words.share(formatShare(row.share))}`).join(", "))}>
          {[...named, ...room].filter((row) => row.tokens > 0).map((row) => <span key={row.name} className={`fill-${row.kind}`} style={{ flexGrow: row.tokens }} title={`${row.name}, ${formatShort(row.tokens)}`} />)}
        </div>
        {assumed && <p className="help">{most ? words.notLoaded(formatShort(window), formatShort(most)) : words.assumed(formatShort(window))}</p>}
      </div>
      <CompactLevel window={assumed ? null : window} />
      {automatic && used > compactAt && <p className="context-note" role="status">{!due ? words.littleToWin : busy ? words.dueNow : words.due}</p>}
      <div className="context-groups">
        <Rows rows={named} />
        {room.length > 0 && <Rows rows={room} />}
        {onDemand.length > 0 && <Rows rows={onDemand.map(({ name, items }) => ({ name, kind: "buffer", tokens: items.reduce((sum, item) => sum + item.tokens, 0), share: null }))} />}
      </div>
      <SkillSection id={id} skills={skills} context={context} busy={busy} close={close} />
      {lists && <Lists lists={lists} />}
      <div className="context-foot">
        <span>{standing(context)}</span>
        <Button needsServer blocked={busy ? strings.chat.busy : null} onClick={compactNow}>{words.compact}</Button>
      </div>
    </div>
  );
}

/** One line on what comes next, beside the button that does it now. */
function standing({ window, used, compactAt, automatic, compacting, due }: ContextUse): string {
  if (compacting) return words.busy;
  if (!automatic) return words.isOff;
  if (due) return words.next;
  if (used > compactAt) return words.waits;
  return compactAt - used <= window * 0.1 ? words.soon : words.room(formatShort(compactAt - used));
}

function Rows({ rows }: { rows: { name: string; kind: Kind; tokens: number; share: number | null }[] }) {
  return (
    <dl className="context-rows">
      {rows.map(({ name, kind, tokens, share }) => (
        <div key={name}>
          <dt><span className={`swatch fill-${kind}`} aria-hidden="true" />{name}</dt>
          <dd>{formatShort(tokens)}</dd>
          <dd className="context-share">{share === null ? <><span aria-hidden="true">{words.none}</span><span className="visually-hidden">{words.noShare}</span></> : words.share(formatShare(share))}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The names behind the figures. Read when the panel opens, and again when what the conversation was given changes. */
function useContextLists(id: string, { parts }: ContextUse): ContextLists | null {
  const [lists, setLists] = useState<ContextLists | null>(null);
  const given = JSON.stringify(parts.filter((part) => part.name !== "Conversation"));
  useEffect(() => {
    let current = true;
    void given;
    // The panel is complete without them, so a failure is not worth a message.
    call("conversations.contextLists", { id }).then((found) => { if (current) setLists(found); }, () => undefined);
    return () => { current = false; };
  }, [id, given]);
  return lists;
}

function Lists({ lists }: { lists: ContextLists }) {
  const groups = (Object.keys(words.lists) as (keyof ContextLists)[]).map((key) => ({ key, items: lists[key].map((item) => (typeof item === "string" ? { name: item, tokens: null } : item)) })).filter(({ items }) => items.length > 0);
  return (
    <div className="context-lists">
      {groups.map(({ key, items }) => (
        <details key={key}>
          <summary><span>{words.lists[key]}</span><span>{items.length}</span></summary>
          <ul>{items.map(({ name, tokens }, index) => <li key={`${index} ${name}`}><span title={name}>{name}</span>{tokens !== null && <span>{formatShort(tokens)}</span>}</li>)}</ul>
        </details>
      ))}
    </div>
  );
}

const asPercent = (share: number): number => Math.round(share * 100);
const levels = Array.from({ length: Math.round((compactionLevels.highest - compactionLevels.lowest) / compactionLevels.step) + 1 }, (_, index) => asPercent(compactionLevels.highest - index * compactionLevels.step));

/** The same setting as in Settings, in tokens of this window when its size is known. */
function CompactLevel({ window }: { window: number | null }) {
  const id = useId();
  const away = useServerBlock();
  const chosen = useStore(preferences, (state) => state.settings?.compaction);
  // What was picked, until the server has it.
  const [picked, setPicked] = useState<string | null>(null);
  if (!chosen) return null;
  const saved = asPercent(chosen.at);
  const value = picked ?? (chosen.automatic ? String(saved) : "off");
  const pick = (next: string): void => {
    setPicked(next);
    const change = next === "off" ? { automatic: false } : { automatic: true, at: Number(next) / 100 };
    void attempt(() => updatePreferences({ compaction: { ...chosen, ...change } })).finally(() => setPicked((now) => (now === next ? null : now)));
  };
  return (
    <div className="compact-level">
      <div>
        <label htmlFor={id}>{words.at}</label>
        <select id={id} value={value} disabled={away !== null} title={away ?? undefined} aria-describedby={`${id}-help`} onChange={(event) => pick(event.target.value)}>
          {[...new Set([...levels, saved])].sort((a, b) => b - a).map((level) => <option key={level} value={level}>{window === null ? words.percent(level) : words.level(formatShort((window * level) / 100), level)}</option>)}
          <option value="off">{words.off}</option>
        </select>
      </div>
      <p className="help" id={`${id}-help`}>{value === "off" ? words.offHelp : words.atHelp}</p>
    </div>
  );
}

function Ring({ share }: { share: number }) {
  const length = 2 * Math.PI * 6;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" className="ring-back" />
      <circle cx="8" cy="8" r="6" className="ring-front" strokeDasharray={`${share * length} ${length}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}
