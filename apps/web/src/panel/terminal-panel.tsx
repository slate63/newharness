import type { BackgroundCommand, Terminal } from "@newharness/protocol";
import { type KeyboardEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { OutputDialog } from "../agent/output-dialog.tsx";
import { CommandRows } from "../agent/work-strip.tsx";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { LinkDialog } from "../conversation/link-dialog.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { addFiles } from "../state/drafts.ts";
import { openConversation } from "../state/open-conversation.ts";
import { programBlock } from "../state/previews.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { closeTerminal, loadTerminals, openTerminal, readAloud, setReadAloud, showTerminal, terminalBlock, terminals, useTerminals } from "../state/terminals.ts";
import { showToast } from "../state/toasts.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { ActionButton, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { useDark } from "../ui/theme.ts";
import { PortButton, PortOffers } from "./preview-ports.tsx";
import { PanelHead } from "./side-panel.tsx";
import type { drawTerminal, TerminalView } from "./terminal-screen.ts";
import "../styles/terminals.css";

const words = strings.terminals;
/** As much of a selection as goes into a message. */
const mostAdded = 20_000;
const nothing: BackgroundCommand[] = [];

/** The terminals of a workspace at an address of their own. */
export function TerminalScreen({ workspaceId }: { workspaceId: string }) {
  return <><ScreenHead title={words.title} workspaceId={workspaceId} /><Terminals workspaceId={workspaceId} conversationId={null} /></>;
}
/** The same beside a conversation that works there. */
export function TerminalPanel({ conversationId }: { conversationId: string }) {
  const workspaceId = useStore(conversations, ({ byId }) => byId[conversationId]?.workspaceId ?? null);
  return <><PanelHead><h2>{words.title}</h2></PanelHead>{workspaceId !== null && <Terminals key={workspaceId} workspaceId={workspaceId} conversationId={conversationId} />}</>;
}

function Terminals({ workspaceId, conversationId }: { workspaceId: string; conversationId: string | null }) {
  const list = useTerminals(workspaceId);
  const workspace = useWorkspace(workspaceId);
  const online = useStore(link, ({ status }) => status === "open");
  const chosen = useStore(terminals, ({ shown }) => shown[workspaceId]);
  const isOpening = useStore(terminals, ({ opening }) => opening[workspaceId] === true);
  const isAloud = useStore(readAloud, ({ on }) => on);
  const [problem, setProblem] = useState("");
  useEffect(() => { if (online) void attempt(async () => { await loadTerminals(workspaceId); setProblem(""); }, setProblem); }, [online, workspaceId]);
  const shown = list?.find(({ id }) => id === chosen) ?? list?.at(-1);
  const blocked = workspace ? terminalBlock(workspace) : null;
  const open = (): Promise<void> => openTerminal(workspaceId);
  const noPrograms = workspace && programBlock(workspace);
  const program = shown?.state === "running" ? { workspaceId, conversationId: null, handle: shown.id } : null;
  return (
    <div className="terminals">
      <div className="terminal-bar">
        {list && list.length > 0 && (
          <span className="segments" role="group" aria-label={words.list}>
            {list.map((each) => (
              <Button key={each.id} small aria-pressed={each === shown} onClick={() => showTerminal(workspaceId, each.id)}>
                {each.name}{each.busy && <span className="terminal-busy" role="img" aria-label={words.busy} title={words.busy} />}{each.state === "ended" && <span className="help">({words.ended})</span>}
              </Button>
            ))}
          </span>
        )}
        <ActionButton small icon="plus" blocked={blocked ?? (isOpening ? words.opening : null)} action={open}>{words.open}</ActionButton>
        {(program || noPrograms) && <PortButton place={program} blocked={noPrograms} />}
        {shown && <Button small look="quiet" needsServer aria-label={words.closeNamed(shown.name)} onClick={() => void closeTerminal(shown)}>{words.close}</Button>}
      </div>
      {program && <PortOffers of={[program]} />}
      {problem && <Notice tone="error">{problem}</Notice>}
      {!online && shown && shown.state !== "ended" && <p className="item-note" role="status">{words.offline}</p>}
      {shown ? <OneTerminal key={shown.id} terminal={shown} conversationId={conversationId} isOnline={online} isAloud={isAloud} />
        : isOpening || (!list && !problem) ? <Loading label={isOpening ? words.opening : undefined} /> : !problem && <p className="terminal-none">{blocked ?? words.none}</p>}
      {conversationId !== null && <AssistantCommands conversationId={conversationId} />}
    </div>
  );
}

function OneTerminal({ terminal, conversationId, isOnline, isAloud }: { terminal: Terminal; conversationId: string | null; isOnline: boolean; isAloud: boolean }) {
  const { id, workspaceId, name, kind, cols, rows, state, exitCode, endedWhy } = terminal;
  const isLines = kind === "lines";
  const place = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<TerminalView | null>(null);
  const [selected, setSelected] = useState("");
  const [address, setAddress] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const isDark = useDark();
  const isEnded = state === "ended";
  const begin = useEffectEvent((draw: typeof drawTerminal, element: HTMLElement): TerminalView => draw(element, id, { cols, rows, label: isLines ? words.output(name) : words.screen(name), isAloud, isLines }, {
    onSelect: setSelected, onLink: setAddress, onGone: () => void attempt(() => loadTerminals(workspaceId), setProblem), onProblem: (error) => setProblem(explain(error)),
  }));
  useEffect(() => {
    let made: TerminalView | null = null;
    let wanted = true;
    import("./terminal-screen.ts").then((loaded) => {
      if (!wanted || !place.current) return;
      made = begin(loaded.drawTerminal, place.current);
      setView(made);
      if (!isLines) made.focus();
    }, () => { if (wanted) setProblem(words.failed); });
    return () => {
      wanted = false;
      made?.dispose();
    };
  }, [id, isLines]);
  useEffect(() => { if (view && isOnline) view.attach(); }, [view, isOnline]);
  useEffect(() => view?.setOpen(isOnline && !isEnded && !isLines), [view, isOnline, isEnded, isLines]);
  useEffect(() => view?.setReadAloud(isAloud), [view, isAloud]);
  useEffect(() => view?.setColours(), [view, isDark]);
  useEffect(() => view?.resized({ cols, rows }), [view, cols, rows]);
  const add = (): void => {
    if (conversationId === null) return;
    addFiles(conversationId, [new File([selected.slice(0, mostAdded)], "terminal.txt", { type: "text/plain" })]);
    showToast("info", words.added);
  };
  return (
    <>
      {problem && <Notice tone="error">{problem}</Notice>}
      <div className={isOnline ? "terminal-place" : "terminal-place terminal-away"} ref={place}>{!view && !problem && <Loading />}</div>
      {isEnded && <p className="item-note" role="status">{endedWhy || (exitCode === null ? words.over : words.exit(exitCode))}</p>}
      {isLines && !isEnded && <LineInput terminal={terminal} isOnline={isOnline} onProblem={setProblem} />}
      <div className="terminal-foot">
        {selected && <CopyButton text={selected} label={words.copy} />}
        {selected && conversationId !== null && <Button small look="quiet" icon="clip" onClick={add}>{words.add}</Button>}
        <IconButton small icon="speaker" label={words.readAloud} aria-pressed={isAloud} onClick={() => setReadAloud(!isAloud)} />
        {!isLines && <span className="help">{words.leave}</span>}
      </div>
      {address !== null && <LinkDialog address={address} why={words.link} onClose={() => setAddress(null)} />}
    </>
  );
}

/** Where the built-in shell takes one line after the other. */
function LineInput({ terminal: { id, busy }, isOnline, onProblem }: { terminal: Terminal; isOnline: boolean; onProblem: (problem: string) => void }) {
  const [line, setLine] = useState("");
  const [isSending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const send = (text: string, sent?: () => void): Promise<unknown> => attempt(async () => { await call("terminals.input", { id, text }); onProblem(""); sent?.(); }, onProblem);
  const blocked = isOnline ? (busy || isSending ? words.waits : null) : words.offline;
  const run = async (): Promise<void> => {
    if (blocked !== null) return;
    setSending(true);
    // What was not taken stays to be sent again.
    await send(line, () => setLine(""));
    setSending(false);
  };
  const stop = (): Promise<unknown> => send("\u0003");
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const { key, ctrlKey, shiftKey, nativeEvent: { isComposing }, currentTarget: { selectionStart, selectionEnd } } = event;
    if (key === "Enter" && !shiftKey && !isComposing) { event.preventDefault(); void run(); }
    // With a selection it copies, as everywhere.
    if (key === "c" && ctrlKey && busy && selectionStart === selectionEnd) { event.preventDefault(); void stop(); }
  };
  return (
    <div className="terminal-line">
      <p className="help" id={`shell-${id}`}>{words.builtIn}</p>
      <div>
        <textarea ref={field} rows={1} value={line} maxLength={65_536} aria-label={words.line} aria-describedby={`shell-${id}`} placeholder={words.lineHint} autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="go"
          onChange={({ target }) => setLine(target.value)} onKeyDown={onKeyDown} />
        {busy ? <Button small needsServer icon="stop" onClick={() => void stop()}>{words.stop}</Button> : <Button small blocked={blocked} onClick={() => { void run(); field.current?.focus(); }}>{words.run}</Button>}
      </div>
    </div>
  );
}

/** What the assistant started in the background of this conversation. Its commands never run in a person's terminal. */
function AssistantCommands({ conversationId }: { conversationId: string }) {
  const background = useStore(openConversation, ({ current }) => (current?.id === conversationId ? current.background : undefined)) ?? nothing;
  const [handle, setHandle] = useState<string | null>(null);
  const command = background.find((each) => each.handle === handle);
  // One that was stopped has no exit code. Whoever stopped it is done with it.
  const listed = background.filter((each) => each.running || each.exitCode !== null);
  if (listed.length === 0 && !command) return null;
  return (
    <section className="terminal-commands" aria-label={words.assistant}>
      <h3>{words.assistant}</h3>
      <CommandRows id={conversationId} commands={listed} onOutput={setHandle} />
      {command && <OutputDialog key={command.handle} conversationId={conversationId} command={command} onClose={() => setHandle(null)} />}
    </section>
  );
}
