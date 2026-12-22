import type { ContextUse } from "@newharness/protocol";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { formatTokens } from "../ui/format.ts";
import { warning } from "./context-warning.ts";
import type { ChatCommand } from "./chat-command.ts";
import { ActionButton } from "../ui/parts.tsx";
import { Popover } from "../ui/popover.tsx";
import { type ChatSkills, meterLabel, SkillCount, SkillSection } from "./skill-section.tsx";

const words = strings.context;

const meterId = (id: string): string => `context-${id}`;
const compact = (id: string, keep = ""): Promise<unknown> => attempt(() => call("conversations.compact", { id, ...(keep && { keep }) }));

/** Runs a command that is about the conversation itself, not a message. `/compact` may say what the summary must keep. */
export function runCommand(id: string, { name, rest }: ChatCommand): void {
  if (name === "compact") void compact(id, rest);
  else document.getElementById(meterId(id))?.click();
}

/** Says that the window is getting full before anything happens. */
export function ContextWarning({ id, context, busy }: { id: string; context: ContextUse; busy: boolean }) {
  const text = warning(context);
  if (!text) return null;
  return (
    <div className="context-warning" role="status">
      <span>{text}</span>
      <ActionButton small blocked={busy ? strings.chat.busy : null} busyLabel={words.compacting} action={() => compact(id)}>{words.compact}</ActionButton>
    </div>
  );
}

/** How full the window is, and what fills it. */
export function ContextMeter({ id, context, busy, skills }: { id: string; context: ContextUse; busy: boolean; skills: ChatSkills }) {
  const { window, used, parts, trimAt, compactAt, automatic } = context;
  const share = window > 0 ? Math.min(1, used / window) : 0;
  const percent = Math.round(share * 100);
  const level = used >= compactAt ? "full" : used >= trimAt ? "high" : "low";
  const label = meterLabel(words.label(percent), skills.active, context.skills);
  return (
    <Popover label={words.title} button={{ id: meterId(id), look: "quiet", small: true, className: `meter meter-${level}`, "aria-label": label, hint: label, children: <><Ring share={share} />{percent}%<SkillCount active={skills.active} texts={context.skills} /></> }}>
      {(close) => (
        <div className="context">
          <h2>{words.title}</h2>
          <p>{words.used(formatTokens(used), formatTokens(window))}</p>
          <dl className="context-parts">
            {[...parts, { name: words.free, tokens: Math.max(0, window - used) }].map((part) => (
              <div key={part.name}>
                <dt>{words.partNames[part.name] ?? part.name}</dt>
                <dd>{formatTokens(part.tokens)}</dd>
                <span className="bar" aria-hidden="true"><span style={{ inlineSize: `${window > 0 ? (part.tokens / window) * 100 : 0}%` }} /></span>
              </div>
            ))}
          </dl>
          <SkillSection id={id} skills={skills} context={context} busy={busy} close={close} />
          <p className="help">{words.trimAt(formatTokens(trimAt))} {automatic ? words.compactAt(formatTokens(compactAt)) : words.manual}</p>
          <ActionButton small blocked={busy ? strings.chat.busy : null} busyLabel={words.compacting} action={() => compact(id).then(close)}>{words.compact}</ActionButton>
          <p className="help">{words.compactHelp}</p>
        </div>
      )}
    </Popover>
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
