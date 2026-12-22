import type { ReactNode } from "react";
import { Markdown } from "../markdown/markdown.tsx";
import { PanelCard } from "../panel/panel-card.tsx";
import { draftFolder } from "../skills/slash.ts";
import { useFeature } from "../state/server-info.ts";
import { reviewDraft } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { countDiff } from "../ui/diff.ts";
import { DiffCount, DiffView } from "../ui/diff-view.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, CopyButton } from "../ui/parts.tsx";
import { argument, changeFacts, connectorCall, delegateFacts, describeCall, handedOn, helperReports, panelFacts, runFacts } from "./describe-call.ts";
import { HelpersView, useHelperStates } from "./helpers-view.tsx";
import type { ToolUse } from "./history.ts";

const words = strings.tools;
const shortChange = 12;

/** One tool call: a single line that opens to the exact request and its result. */
export function ToolView({ conversationId, use, running, waiting }: { conversationId: string; use: ToolUse; running: boolean; waiting: boolean }) {
  const { call, result } = use;
  const states = useHelperStates(call);
  const { pretty } = describeCall(call);
  const { subject, state } = headline(use);
  const isRun = call.name === "run";
  const command = argument(call, "command");
  const connector = call.name === "call_tool" ? connectorCall(call, result?.body.detail).connector : "";
  const facts = runFacts(result?.body.detail);
  const made = call.name === "panel" && result?.body.ok ? panelFacts(result.body.detail) : null;
  if (made) return <PanelCard {...made} title={argument(call, "title")} />;
  const changed = result?.body.ok ? changeFacts(result.body.detail) : null;
  if (changed) return <><ChangeCard {...changed} /><DraftOffer conversationId={conversationId} use={use} /></>;
  const delegated = call.name === "delegate" ? delegateFacts(result?.body.detail) : null;
  const reports = call.name === "delegate" ? helperReports(result?.body.detail) : [];
  const tasks = states || reports.length > 0 ? handedOn(call) : [];
  return (
    <>
      <details className="tool" open={states !== null && tasks.length > 0}>
        <summary>
          <Icon name={call.name === "activate_skill" ? "skill" : call.name === "call_tool" ? "connector" : "tool"} size={16} />
          <span className="tool-name">{connector || (words.names[call.name] ?? call.name)}</span>
          <span className={isRun ? "tool-subject mono" : "tool-subject"} title={subject}>{subject}</span>
          {state ?? (running ? <Badge tone={waiting ? "warn" : "accent"}>{waiting ? words.waiting : words.running}</Badge> : result && <span className="visually-hidden">{words.ok}</span>)}
        </summary>
        <div className="tool-body">
          {delegated && result ? <><p className="tool-label">{words.summary}{delegated.turns !== null && ` (${words.steps(delegated.turns)})`}</p><Markdown text={result.body.text} /></> : null}
          {tasks.length > 0 ? <HelpersView tasks={tasks} states={states ?? {}} reports={reports} /> : <Block label={isRun && command ? words.command : words.request} text={isRun && command ? command : pretty} />}
          {facts.handle && <p className="help">{words.backgroundHelp(facts.handle, facts.outputPath)}</p>}
          {delegated || tasks.length > 0 ? null : result ? <Block label={isRun ? words.printed : words.result} text={result.body.text} /> : !running && <p className="help">{words.noResult}</p>}
          {result?.body.spill && <p className="help">{words.spilled}</p>}
        </div>
      </details>
      {result?.body.ok && <DraftOffer conversationId={conversationId} use={use} />}
    </>
  );
}

/** A file that was changed: how much, and exactly what. Short changes are open from the start. */
function ChangeCard({ path, diff, created }: { path: string; diff: string; created: boolean }) {
  const count = countDiff(diff);
  return (
    <details className="tool" open={count.added + count.removed <= shortChange}>
      <summary><Icon name="edit" size={16} /><span className="tool-name">{created ? words.names["write"] : words.names["edit"]}</span><span className="tool-subject mono" title={path}>{path}</span>{created && <Badge tone="ok">{strings.agent.statuses.added}</Badge>}<DiffCount {...count} /></summary>
      <DiffView diff={diff} label={path} />
    </details>
  );
}

function Block({ label, text }: { label: string; text: string }) {
  return (
    <>
      <p className="tool-label">{label}<CopyButton iconOnly small text={text} /></p>
      <pre tabIndex={0}><code>{text}</code></pre>
    </>
  );
}

/** What the closed line says: the part of the call that matters, and how it ended when that is worth a word. */
function headline({ call, result }: ToolUse): { subject: string; state: ReactNode } {
  const { subject } = describeCall(call);
  const body = result?.body;
  const failed = body && !body.ok ? <Badge tone="danger">{words.failed}</Badge> : null;
  switch (call.name) {
    case "run": {
      const { exitCode, handle, notAllowed, timedOut } = runFacts(body?.detail);
      if (notAllowed) return { subject, state: <Badge tone="warn">{words.notAllowed}</Badge> };
      if (handle) return { subject, state: <Badge tone="accent">{words.background}</Badge> };
      if (timedOut) return { subject, state: <Badge tone="danger">{words.timedOut}</Badge> };
      return { subject, state: exitCode !== null && exitCode !== 0 ? <Badge tone="danger">{words.exit(exitCode)}</Badge> : failed };
    }
    // The core's own line names the file and the lines it returned.
    case "read": return { subject: body?.ok ? body.summary.replace(/^read /, "") : subject, state: failed };
    case "find": return { subject: `${argument(call, "query")} ${words.findKinds[argument(call, "kind")] ?? ""}`.trim(), state: failed };
    case "call_tool": return { subject: connectorCall(call, body?.detail).tool, state: runFacts(body?.detail).notAllowed ? <Badge tone="warn">{words.notAllowed}</Badge> : failed };
    case "delegate": {
      const tasks = handedOn(call).length;
      const reports = helperReports(body?.detail);
      const done = reports.filter((report) => report.state === "done").length;
      return { subject: tasks ? words.handed(tasks) : subject, state: reports.length > 0 ? <Badge tone={done === reports.length ? "ok" : "warn"}>{words.helpersDone(done, reports.length)}</Badge> : failed };
    }
    case "activate_skill": return { subject: argument(call, "name"), state: failed };
    default: return { subject: body?.summary || subject, state: failed };
  }
}

/** When the assistant wrote a skill, the user can have it checked and installed. The assistant cannot do that itself. */
function DraftOffer({ conversationId, use }: { conversationId: string; use: ToolUse }) {
  const offered = useFeature("skills");
  const { call } = use;
  const path = argument(call, "path");
  const folder = call.name === "run" ? draftFolder(argument(call, "command")) : call.name === "write" && /(^|\/)SKILL\.md$/.test(path) ? path.replace(/\/?SKILL\.md$/, "") || "." : null;
  if (!offered || folder === null) return null;
  return (
    <div className="draft-offer">
      <Icon name="skill" size={16} /><span>{strings.skills.draft}</span>
      <ActionButton small busyLabel={strings.skills.scanning} action={() => reviewDraft(conversationId, folder)}>{strings.skills.installDraft}</ActionButton>
    </div>
  );
}
