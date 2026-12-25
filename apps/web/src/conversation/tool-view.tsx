import type { ReactNode } from "react";
import { Code } from "../code/code.tsx";
import { Markdown } from "../markdown/markdown.tsx";
import { PanelCard } from "../panel/panel-card.tsx";
import { draftFolder } from "../skills/slash.ts";
import { useFeature } from "../state/server-info.ts";
import { reviewDraft } from "../state/skills.ts";
import { strings } from "../strings.ts";
import { countDiff } from "../ui/diff.ts";
import { DiffCount, DiffView } from "../ui/diff-view.tsx";
import { Icon } from "../ui/icons.tsx";
import { useNear } from "../ui/near.ts";
import { ActionButton, Badge, CopyButton } from "../ui/parts.tsx";
import { argument, changeFacts, connectorCall, delegateFacts, describeCall, goneFacts, handedOn, panelFacts, pastChats, runFacts } from "./describe-call.ts";
import { HelpersCard, useHelperRows } from "./helpers-view.tsx";
import type { ToolUse } from "./history.ts";
import { FoundChats } from "./past-chats.tsx";
import { SignInOffer } from "./sign-in-offer.tsx";
import { ToolGave } from "./tool-gave.tsx";
import { isWebCall } from "./web-call.ts";
import { WebRow } from "./web-row.tsx";

const words = strings.tools;
const shortChange = 12;

/** One tool call: a single line that opens to the exact request and its result. */
export function ToolView({ conversationId, use, running, waiting }: { conversationId: string; use: ToolUse; running: boolean; waiting: boolean }) {
  const { call, result } = use;
  const helpers = useHelperRows(use, running);
  const { pretty, language } = describeCall(call);
  const { subject, state } = headline(use);
  const isRun = call.name === "run";
  const command = argument(call, "command");
  const connector = call.name === "call_tool" ? connectorCall(call, result?.body.detail).connector : "";
  const facts = runFacts(result?.body.detail);
  if (helpers.rows.length > 0) return <HelpersCard conversationId={conversationId} call={call} rows={helpers.rows} live={helpers.live} note={helpers.rows.some((row) => row.state === "interrupted") ? (result?.body.text ?? words.noResult) : ""} />;
  if (isWebCall(call, result?.body.detail)) return <WebRow use={use} running={running} waiting={waiting} />;
  const made = call.name === "panel" && result?.body.ok ? panelFacts(result.body.detail) : null;
  if (made) return <PanelCard {...made} title={made.title || argument(call, "title")} />;
  const gone = result?.body.ok ? goneFacts(result.body.detail) : null;
  const changed = result?.body.ok && !gone ? changeFacts(result.body.detail) : null;
  if (changed) return <><ChangeCard {...changed} /><DraftOffer conversationId={conversationId} use={use} /></>;
  const delegated = call.name === "delegate" ? delegateFacts(result?.body.detail) : null;
  return (
    <>
      <details className="tool">
        <summary>
          <Icon name={call.name === "activate_skill" ? "skill" : call.name === "call_tool" ? "connector" : "tool"} size={16} />
          <span className="tool-name">{gone ? (gone.to === null ? words.went.deleted : words.went.moved) : connector || (words.names[call.name] ?? call.name)}</span>
          <span className={isRun ? "tool-subject mono" : "tool-subject"} title={subject}>{subject}</span>
          {state ?? (running ? <Badge tone={waiting ? "warn" : "accent"}>{waiting ? words.waiting : words.running}</Badge> : result && <span className="visually-hidden">{words.ok}</span>)}
        </summary>
        <div className="tool-body">
          {delegated && result ? <><p className="tool-label">{words.summary}{delegated.turns !== null && ` (${words.steps(delegated.turns)})`}</p><Markdown text={result.body.text} /></> : null}
          <Block label={isRun && command ? words.command : words.request} text={isRun && command ? command : pretty} language={isRun && command ? "bash" : language} />
          {facts.handle && <p className="help">{words.backgroundHelp(facts.handle, facts.outputPath)}</p>}
          {delegated ? null : result ? <Block label={isRun ? words.printed : words.result} text={result.body.text} /> : !running && <p className="help">{words.noResult}</p>}
          {facts.inShell && !facts.notAllowed && <p className="help">{strings.commands.ranInShell}</p>}
          {facts.on && (facts.exitCode !== null || facts.timedOut || facts.handle) && <p className="help" dir="auto">{strings.commands.ranOn(facts.on)}</p>}
          {result?.body.spill && <p className="help">{words.spilled}</p>}
        </div>
      </details>
      {(call.name === "find" || call.name === "read") && <FoundChats chats={pastChats(result?.body.detail)} />}
      <SignInOffer detail={result?.body.detail} />
      {connector && <ToolGave connector={connector} detail={result?.body.detail} />}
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

const nothing = (): void => undefined;

function Block({ label, text, language = "" }: { label: string; text: string; language?: string }) {
  // A chat can hold hundreds of steps, and hardly any is opened. The others ask for no colours.
  const [ref, isNear] = useNear<HTMLPreElement>(nothing);
  return (
    <>
      <p className="tool-label">{label}<CopyButton iconOnly small text={text} /></p>
      <pre ref={ref} tabIndex={0}><code><Code text={text} language={isNear ? language : ""} /></code></pre>
    </>
  );
}

/** What the closed line says: the part of the call that matters, and how it ended when that is worth a word. */
function headline({ call, result }: ToolUse): { subject: string; state: ReactNode } {
  const { subject } = describeCall(call);
  const body = result?.body;
  const refused = runFacts(body?.detail).notAllowed;
  const gone = body?.ok ? goneFacts(body.detail) : null;
  if (gone) return { subject: gone.to === null ? gone.path : words.went.fromTo(gone.path, gone.to), state: null };
  const failed = body && !body.ok ? (refused && call.name !== "run" ? <Badge tone="warn">{words.notAllowed}</Badge> : <Badge tone="danger">{words.failed}</Badge>) : null;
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
    case "call_tool": return { subject: connectorCall(call, body?.detail).tool, state: failed };
    case "delegate": {
      const tasks = handedOn(call).length;
      return { subject: tasks ? words.handed(tasks) : subject, state: failed };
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
