import type { ContextUse } from "@newharness/protocol";
import { useRef, useState, type KeyboardEvent } from "react";
import { AutoCompact } from "../settings/auto-compact.tsx";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { formatTokens } from "../ui/format.ts";
import { warning } from "./context-warning.ts";
import type { ChatCommand } from "./chat-command.ts";
import { Button } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { Popover } from "../ui/popover.tsx";
import { type ChatSkills, meterLabel, SkillCount, SkillSection } from "./skill-section.tsx";

const words = strings.context;

const meterId = (id: string): string => `context-${id}`;
const compact = (id: string, keep = ""): Promise<unknown> => attempt(() => call("conversations.compact", { id, ...(keep && { keep }) }));

/** Runs a command that is about the conversation itself, not a message. `/compact` may say what the summary must keep. */
export function runCommand(id: string, { name, rest }: ChatCommand, onCompact: () => void): void {
  if (name === "compact") { onCompact(); void compact(id, rest); }
  else document.getElementById(meterId(id))?.click();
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
export function ContextMeter({ id, context, busy, onCompact, skills }: { id: string; context: ContextUse; busy: boolean; onCompact: () => void; skills: ChatSkills }) {
  const { window, used, parts, trimAt, compactAt, automatic, due, assumed } = context;
  const [preview, setPreview] = useState<number | null>(null);
  const share = window > 0 ? Math.min(1, used / window) : 0;
  const percent = Math.round(share * 100);
  const fullness = due ? "full" : used >= trimAt ? "high" : "low";
  const level = automatic && window > 0 ? (preview ?? compactAt / window) : null;
  const label = meterLabel(words.label(percent), skills.active, context.skills);
  return (
    <Popover label={words.title} button={{ id: meterId(id), look: "quiet", small: true, className: `meter meter-${fullness}`, "aria-label": label, hint: label, children: <><Ring share={share} />{percent}%<SkillCount active={skills.active} texts={context.skills} /></> }}>
      {(close) => (
        <div className="context">
          <h2>{words.title}</h2>
          <div className="usage">
            <p>{(assumed ? words.usedAssumed : words.used)(formatTokens(used), formatTokens(window))}</p>
            <div className="usage-bar" role="img" aria-label={words.bar(percent, level === null ? null : Math.round(level * 100))}>
              <span className={due ? "usage-fill usage-due" : "usage-fill"} style={{ inlineSize: `${share * 100}%` }} />
              {level !== null && <span className="usage-mark" style={{ insetInlineStart: `${level * 100}%` }} />}
            </div>
          </div>
          <AutoCompact window={assumed ? null : window} onPreview={setPreview} />
          {automatic && preview === null && used > compactAt && <p className="context-note" role="status">{!due ? words.littleToWin : busy ? words.dueNow : words.due}</p>}
          <CompactNow busy={busy} start={(keep) => { close(); onCompact(); void compact(id, keep); }} />
          <dl className="context-parts">
            {[...parts, ...(assumed ? [] : [{ name: words.free, tokens: Math.max(0, window - used) }])].map((part) => (
              <div key={part.name}>
                <dt>{words.partNames[part.name] ?? part.name}</dt>
                <dd>{formatTokens(part.tokens)}</dd>
                <span className="bar" aria-hidden="true"><span style={{ inlineSize: `${window > 0 ? (part.tokens / window) * 100 : 0}%` }} /></span>
              </div>
            ))}
          </dl>
          <SkillSection id={id} skills={skills} context={context} busy={busy} close={close} />
          {!assumed && <p className="help">{words.trimAt(formatTokens(Math.round(trimAt)))}</p>}
        </div>
      )}
    </Popover>
  );
}

/** The box closes at once: the conversation itself shows the work and its result, at its end, which `onCompact` brings into view. */
function CompactNow({ busy, start }: { busy: boolean; start: (keep: string) => void }) {
  const [keep, setKeep] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  // Not a form of its own: it already sits inside the message form, which Enter would send.
  const enter = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    button.current?.click();
  };
  return (
    <div className="compact-now">
      <TextField label={words.keep} placeholder={words.keepExample} maxLength={2000} value={keep} onChange={setKeep} onKeyDown={enter} />
      <Button ref={button} needsServer blocked={busy ? strings.chat.busy : null} onClick={() => start(keep.trim())}>{words.compact}</Button>
      <p className="help">{words.compactHelp}</p>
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
