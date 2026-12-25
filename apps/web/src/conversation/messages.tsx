import type { Attachment, CommentTarget, ModelRef, OtherName, PanelItem } from "@newharness/protocol";
import { Fragment, memo, useMemo, useState } from "react";
import { CommentOnPart } from "../agent/plan-card.tsx";
import { FileCards } from "../files/file-cards.tsx";
import { Markdown, type OnFile } from "../markdown/markdown.tsx";
import { withSources } from "../markdown/page-numbers.ts";
import { PictureView } from "../pictures/picture.tsx";
import { attempt, call } from "../state/calls.ts";
import { partsOfPlan } from "../state/comments.ts";
import { conversations } from "../state/conversations.ts";
import { fileNamed, files, showFile } from "../state/files.ts";
import { answeredLabel, modelLabel, models, sameModel } from "../state/models.ts";
import { aboutAgain } from "../state/about.ts";
import { panel } from "../state/panel.ts";
import { isPage, openPreview } from "../state/previews.ts";
import { useStore } from "../state/store.ts";
import { routeAddress } from "../state/route.ts";
import { openConversation, type Partial } from "../state/open-conversation.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatTokens, formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, CopyButton, Notice } from "../ui/parts.tsx";
import { Popover } from "../ui/popover.tsx";
import { read } from "../voice/player.ts";
import { useCanRead } from "../voice/voice-settings.tsx";
import { AboutLine } from "./about-line.tsx";
import { inside, nameOf } from "../workspaces/names.ts";
import { changeFacts, madeFiles } from "./describe-call.ts";
import { commentsWith, offersGoOn, type EventOf, type Item, type Marker, type Step, type Versions } from "./history.ts";
import { itemTold } from "./item-told.ts";
import { researchTold } from "../research/research-told.ts";
import { ModelMenu } from "./model-menu.tsx";
import { FromChats, linkedChatSaid, WithChatLinks } from "./past-chats.tsx";
import { ToolView } from "./tool-view.tsx";
import { ReplyFacts } from "./reply-facts.tsx";
import { WebSources } from "./web-sources.tsx";

const words = strings.chat;
const none: PanelItem[] = [];
type Of<T extends Item["type"]> = Extract<Item, { type: T }>;
const regenerate = (id: string, eventId: string, model?: ModelRef): Promise<unknown> => attempt(() => call("conversations.regenerate", model ? { id, eventId, model } : { id, eventId }));

export function Switcher({ id, versions, busy }: { id: string; versions: Versions | null; busy: boolean }) {
  if (!versions) return null;
  const { index, ids } = versions;
  const show = (offset: number) => () => {
    const eventId = ids[index + offset];
    // The new head also arrives as a pushed event, which is what changes the page.
    if (eventId) void attempt(() => call("conversations.selectBranch", { id, eventId }));
  };
  const blocked = busy ? words.busy : null;
  return (
    <span className="switcher" role="group" aria-label={words.branchLabel(index + 1, ids.length)}>
      <IconButton small icon="chevronLeft" label={words.previousBranch} needsServer blocked={index === 0 ? words.branchLabel(1, ids.length) : blocked} onClick={show(-1)} />
      <span>{words.branch(index + 1, ids.length)}</span>
      <IconButton small icon="chevronRight" label={words.nextBranch} needsServer blocked={index === ids.length - 1 ? words.branchLabel(ids.length, ids.length) : blocked} onClick={show(1)} />
    </span>
  );
}

export const UserMessage = memo(function UserMessage({ id, item, busy, onRewind }: { id: string; item: Of<"user">; busy: boolean; onRewind: ((event: EventOf<"user">) => void) | null }) {
  const { event, versions, refused, isCopied } = item;
  const who = isCopied ? strings.shares.copied : words.you;
  const [editing, setEditing] = useState(false);
  const { text, attachments } = event.body;
  return (
    <article className="message message-user" aria-label={who} data-event={event.id}>
      <header className="message-head"><strong>{who}</strong><time dateTime={event.at}>{formatWhen(event.at)}</time></header>
      {event.body.skill && <p className="started"><Icon name="skill" size={14} />{strings.skills.startedWith(event.body.skill)}</p>}
      {event.body.about && !editing && <AboutLine about={event.body.about} />}
      {editing ? <EditMessage id={id} event={event} busy={busy} onClose={() => setEditing(false)} /> : <p className="user-text" dir="auto"><WithChatLinks text={text} /></p>}
      <MessagePictures id={id} files={attachments} />
      {attachments.length > 0 && (
        <ul className="chips" aria-label={strings.attachments.list}>
          {attachments.map((file) => <li key={file.id} className="chip" title={file.note}><Icon name="clip" size={14} /><span className="chip-name" dir="auto">{file.name}</span><small>{refused.has(file.id) ? strings.attachments.refused : strings.attachments.delivery[file.delivery]}{file.private && `, ${strings.attachments.makePrivate.toLowerCase()}`}</small></li>)}
        </ul>
      )}
      {event.body.swarm?.atOnce === 1 && <p className="quiet-note" role="note">{strings.agent.oneAtATime}</p>}
      {!editing && (
        <footer className="message-foot">
          <CopyButton iconOnly small text={text} />
          <IconButton small icon="edit" label={words.editMessage} needsServer blocked={busy ? words.busy : null} onClick={() => setEditing(true)} />
          {onRewind && <IconButton small icon="rewind" label={strings.agent.rewindHere} needsServer blocked={busy ? words.busy : null} onClick={() => onRewind(event)} />}
          <Switcher id={id} versions={versions} busy={busy} />
        </footer>
      )}
    </article>
  );
});

/** One attached before the server told pictures by their bytes says so only by its name. */
const isPicture = ({ picture, mediaType }: Attachment): boolean => (picture === undefined ? mediaType.startsWith("image/") : picture !== null);

function MessagePictures({ id, files }: { id: string; files: Attachment[] }) {
  const shown = files.filter(isPicture);
  if (shown.length === 0) return null;
  return (
    <ul className="message-pictures" aria-label={strings.pictures.list}>
      {shown.map((file) => <li key={file.id}><PictureView of={{ conversationId: id, attachmentId: file.id }} name={file.name} picture={file.picture ?? null} bytes={file.bytes} height={240} canDownload={false} /></li>)}
    </ul>
  );
}

function EditMessage({ id, event, busy, onClose }: { id: string; event: EventOf<"user">; busy: boolean; onClose: () => void }) {
  const [text, setText] = useState(event.body.text);
  const attachments = event.body.attachments.map((file) => file.id);
  const items = useStore(panel, (state) => (state.conversationId === id ? state.items : none));
  const [isAbout, setIsAbout] = useState(true);
  const about = useMemo(() => (isAbout ? aboutAgain(event.body.about, items) : null), [isAbout, event, items]);
  const comments = useStore(openConversation, ({ current }) => (current?.id === id ? commentsWith(current.events, event.id) : 0));
  const send = (): Promise<unknown> =>
    attempt(async () => {
      await call("conversations.send", { id, text, parentId: event.parentId, ...(attachments.length > 0 && { attachments }), ...(about && { about: about.marked }) });
      onClose();
    });
  return (
    <div className="edit">
      {about && <AboutLine about={about} onRemove={() => setIsAbout(false)} />}
      <textarea dir="auto" value={text} rows={Math.min(12, text.split("\n").length + 1)} aria-label={words.editMessage} autoFocus onChange={(change) => setText(change.target.value)} onKeyDown={(key) => key.key === "Escape" && onClose()} />
      <p className="help">{words.editHelp}{comments > 0 && ` ${strings.comments.notSentAgain(comments)}`}</p>
      <div className="card-actions">
        <ActionButton small look="primary" blocked={busy ? words.busy : text.trim() ? null : words.empty} busyLabel={words.sending} action={send}>{words.sendEdited}</ActionButton>
        <Button small onClick={onClose}>{strings.cancel}</Button>
      </div>
    </div>
  );
}

/** A finished reply, or one still growing when `live` is set. `newest`: no message or reply comes after it. `isPlan`: it ends with a plan that waits for an answer. */
export const Reply = memo(function Reply({ id, item, live, waiting, busy, newest, isPlan, lastModel }: { id: string; item: Of<"reply">; live: boolean; waiting: boolean; busy: boolean; newest: boolean; isPlan: boolean; lastModel: ModelRef | null }) {
  const { steps, last, versions, userEventId } = item;
  const parts = useMemo(() => (isPlan && last ? partsOfPlan(last.id, last.body.text) : undefined), [isPlan, last]);
  const texts = steps.flatMap((step) => (step.type === "assistant" && step.event.body.text ? [{ eventId: step.event.id, text: step.event.body.text }] : []));
  const text = texts.map((each) => each.text).join("\n\n");
  const webSources = steps.flatMap((step) => (step.type === "assistant" ? (step.event.body.webSources ?? []) : []));
  const blocked = busy ? words.busy : null;
  const label = useStore(models, () => answeredLabel(last?.body.answeredBy ?? last?.body.model ?? ""));
  const canRead = useCanRead();
  return (
    <article className="message message-reply" aria-label={words.assistant}>
      <header className="message-head"><strong>{label || words.assistant}</strong>{last && <time dateTime={last.at}>{formatWhen(last.at)}</time>}</header>
      <Steps id={id} steps={steps} live={live} waiting={waiting} plan={parts} />
      {!live && last && (
        <>
          <Ending last={last} retry={userEventId ? () => regenerate(id, userEventId) : null} goOn={newest ? () => attempt(() => call("conversations.goOn", { id })) : null} busy={busy} />
          <PagesChanged id={id} steps={steps} />
          <footer className="message-foot">
            {text && <CopyButton iconOnly small text={withSources(text, webSources)} label={words.copyReply} />}
            {text && canRead && <IconButton small icon="speaker" label={strings.voice.read} onClick={() => read(texts)} />}
            {userEventId && (
              <>
                <IconButton small icon="retry" label={words.regenerate} needsServer blocked={blocked} onClick={() => void regenerate(id, userEventId)} />
                <Popover menu label={words.retryWith} button={{ look: "quiet", small: true, needsServer: true, blocked, className: "picker", "aria-label": words.retryWith, hint: words.retryWith, children: <Icon name="chevronDown" size={14} /> }}>
                  {(close) => <ModelMenu selected={lastModel} onSelect={(model) => { close(); void regenerate(id, userEventId, model); }} />}
                </Popover>
              </>
            )}
            <Switcher id={id} versions={versions} busy={busy} />
            <span className="message-facts">
              {last.body.usedMemory && <a href={routeAddress({ screen: "memory" })} title={strings.memory.usedHint}>{strings.memory.used}</a>}
              <ReplyFacts steps={steps} />
            </span>
          </footer>
        </>
      )}
    </article>
  );
});

/** The pages of the workspace that a reply wrote, to look at them. */
function PagesChanged({ id, steps }: { id: string; steps: Step[] }) {
  const workspaceId = useStore(conversations, ({ byId }) => byId[id]?.workspaceId ?? null);
  const changed = steps.flatMap((step) => (step.type === "assistant" ? step.tools : [])).flatMap(({ result }) => (result?.body.ok ? (changeFacts(result.body.detail)?.path ?? []) : []));
  const pages = [...new Set(changed.map(inside).filter(isPage))].slice(0, mostPages);
  if (workspaceId === null || pages.length === 0) return null;
  return <div className="row-actions" role="group" aria-label={strings.previews.below}>{pages.map((path) => <Button key={path} small icon="play" needsServer hint={path} onClick={() => void openPreview(workspaceId, path)}>{strings.previews.of(nameOf(path))}</Button>)}</div>;
}
const mostPages = 4;

/** Lets a text open the files of its conversation that it names. */
function useOnFile(conversationId: string): OnFile | undefined {
  const list = useStore(files, (state) => (state.conversationId === conversationId ? state.list : null));
  return useMemo(() => {
    if (!list?.length) return undefined;
    return (name) => { const file = fileNamed(list, name); return file && (() => showFile(file.id)); };
  }, [list]);
}

function Steps({ id: conversationId, steps, live, waiting, plan }: { id: string; steps: Step[]; live: boolean; waiting: boolean; /** The parts of the plan in the last step. */ plan: CommentTarget[] | undefined }) {
  const onFile = useOnFile(conversationId);
  return steps.map((step, index) => {
    if (step.type === "marker") return <MarkerView key={step.event.id} event={step.event} />;
    const { id, body } = step.event;
    const current = live && index === steps.length - 1;
    return (
      <div key={id} className="step" data-event={id}>
        {step.otherName && <OtherNameLine {...step.otherName} />}
        {body.reasoning && <Reasoning text={body.reasoning} live={false} />}
        {body.text && <Markdown text={body.text} sources={body.webSources} conversationId={conversationId} onFile={onFile} beside={plan?.[0]?.eventId === id ? (at) => plan[at] && <CommentOnPart target={plan[at]} /> : undefined} />}
        {step.tools.map((use) => (
          <Fragment key={use.call.id}>
            <ToolView conversationId={conversationId} use={use} running={current && !use.result} waiting={waiting} />
            <FileCards conversationId={conversationId} ids={madeFiles(use.result?.body.detail)} />
          </Fragment>
        ))}
        {body.sources && body.sources.length > 0 && <p className="sources"><strong>{words.sources}:</strong> {body.sources.join(", ")}</p>}
        {body.webSources && <WebSources sources={body.webSources} />}
        {body.chats && <FromChats chats={body.chats} />}
      </div>
    );
  });
}

/** Said where the model program begins to answer with another model than the one it is asked for, and where that one is back. */
function OtherNameLine({ name, asked }: OtherName) {
  const said = useStore(models, () => (name === asked ? strings.chats.answeredAgain(answeredLabel(asked)) : strings.chats.answeredInstead(answeredLabel(name), answeredLabel(asked))));
  return <p className="marker"><span>{said}</span></p>;
}

function Ending({ last, retry, goOn, busy }: { last: EventOf<"assistant">; retry: (() => Promise<unknown>) | null; goOn: (() => Promise<unknown>) | null; busy: boolean }) {
  const { finish, problem } = last.body;
  if (finish === "stop" || finish === "tools") return null;
  if (offersGoOn(finish, problem)) {
    return <Notice tone="warn" action={goOn && <ActionButton small look="primary" blocked={busy ? words.busy : null} action={goOn}>{strings.starts.goOn}</ActionButton>}>{problem}</Notice>;
  }
  const said = finish === "stopped" ? words.stopped : finish === "length" ? words.length : words.failedReply;
  return (
    <Notice tone={finish === "failed" ? "error" : "warn"} action={retry && <ActionButton small icon="retry" blocked={busy ? words.busy : null} action={retry}>{strings.retry}</ActionButton>}>
      {said}{problem && <> {problem}</>}
    </Notice>
  );
}

export function Reasoning({ text, live }: { text: string; live: boolean }) {
  return (
    <details className="reasoning">
      <summary>{live ? words.reasoningNow : words.reasoning}{live && <span className="dots" aria-hidden="true" />}</summary>
      <Markdown text={text} streaming={live} />
    </details>
  );
}

/** What is arriving right now, drawn under the finished steps of the same reply. */
export function LiveReply({ partial, waiting, showHead, model }: { partial: Partial | null; waiting: string; showHead: boolean; model: ModelRef }) {
  const { text = "", reasoning = "", tool = "", output = "" } = partial ?? {};
  const nothing = !text && !reasoning && !tool && !output;
  const label = useStore(models, () => modelLabel(model));
  return (
    <article className={showHead ? "message message-reply live" : "message message-reply live live-continued"} aria-label={words.assistant} aria-busy="true">
      {showHead && <header className="message-head"><strong>{label}</strong></header>}
      {reasoning && <Reasoning text={reasoning} live={!text && !tool} />}
      {text && <Markdown text={text} streaming />}
      {tool && <p className="live-line"><span className="spinner" aria-hidden="true" />{words.preparingTool("")}</p>}
      {output && <div className="live-output" dir="ltr" tabIndex={0} role="region" aria-label={strings.tools.output}><pre><code>{output}</code></pre></div>}
      {nothing && <p className="live-line"><span className="spinner" aria-hidden="true" />{waiting}</p>}
    </article>
  );
}

const Told = ({ line, text }: { line: string; text: string }) => <details className="quiet-note"><summary>{line}</summary><pre className="subject" tabIndex={0}><code>{text}</code></pre></details>;

/** The core labels its notices "kind:name". Loaded instructions can be read; the rest is one quiet line. */
function NoticeView({ label, text }: { label: string; text: string }) {
  const words = strings.skills;
  const [kind = "", name = ""] = label.split(/:(.*)/s);
  if (kind === "skill") return <details className="quiet-note"><summary>{words.loaded(name)}</summary><pre className="subject" tabIndex={0}><code>{text}</code></pre></details>;
  if (kind === "background") return <details className="quiet-note"><summary>{strings.commands.news(name.split(":")[0] ?? "")}</summary><pre className="subject" tabIndex={0}><code>{text}</code></pre></details>;
  if (kind === "comments") return <details className="quiet-note"><summary>{strings.comments.count(Number(name))}</summary><pre className="subject" tabIndex={0}><code>{text}</code></pre></details>;
  if (kind === "hook") return <Told line={strings.hooks.reminded(name)} text={text} />;
  // The id stands before the name, because two can have the same one.
  if (kind === "go-on" && name.startsWith("hook:")) return <Told line={strings.hooks.wentOn(name.slice(name.indexOf(" ") + 1))} text={text} />;
  if (kind === "shown") {
    const [line = "", ...rest] = text.split("\n");
    return rest.length ? <Told line={line} text={rest.join("\n").trim()} /> : <p className="quiet-note" dir="auto">{line}</p>;
  }
  const told = itemTold(label, text) ?? researchTold(label, text);
  if (told) return <p className="quiet-note" title={text}>{told}</p>;
  if (label === "shared-from") return <p className="marker" role="note"><span dir="auto">{text.split("\n")[0]}</span></p>;
  // The name of a computer can stand in it.
  if (label === "commands") return <p className="quiet-note" dir="auto">{text}</p>;
  if (label === "picture-refused") return <p className="quiet-note">{text}</p>;
  const known = strings.agent.notices[label] ?? (label === "copy" ? strings.copies.notice : undefined) ?? strings.starts.notices[label] ?? linkedChatSaid[kind];
  if (known) return <p className="quiet-note" title={text}>{known}</p>;
  const said = kind === "offer" ? words.offered(name) : kind === "dismissed" ? words.dismissed(name) : label === "correction" ? words.correction : label;
  return <p className="quiet-note" title={text}>{said}</p>;
}

export function MarkerView({ event }: { event: Marker }) {
  const marks = strings.markers;
  if (event.kind === "trim") return <p className="marker"><span>{marks.trim(event.body.collapsed.length)}</span></p>;
  if (event.kind === "notice") return <NoticeView label={event.body.label} text={event.body.text} />;
  const { reason, summary, model, room, from } = event.body;
  const freed = room ? room.before - room.after : 0;
  const compacted = room && freed > 0 ? marks.compacted(formatTokens(room.before), formatTokens(room.after), formatTokens(freed)) : marks.compaction;
  const said = reason === "compaction" ? (from && !sameModel(from, model) ? marks.compactedFor(compacted, modelLabel(model)) : compacted) : reason === "model" ? (sameModel(from, model) ? marks.preparedAgain : marks.model(modelLabel(model))) : reason === "start" ? "" : marks[reason];
  return (
    <div className="marker">
      <span>{said}</span>
      {summary && <details><summary>{marks.compactionSummary}</summary><Markdown text={summary} /></details>}
    </div>
  );
}
