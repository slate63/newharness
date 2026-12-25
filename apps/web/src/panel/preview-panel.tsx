import type { Preview } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { RequestError } from "../protocol-client.ts";
import { attempt, explain } from "../state/calls.ts";
import { openPreview, openProgram, previews, renewPreview, reportPreview, stopPreview, usePreview } from "../state/previews.ts";
import { go } from "../state/route.ts";
import { link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { useChanges } from "../state/workfiles.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { useNarrow } from "../ui/narrow.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { folderOf, nameOf } from "../workspaces/names.ts";
import { type PreviewMessage, readPreviewMessage } from "./frame-message.ts";
import { PanelHead } from "./side-panel.tsx";
import "../styles/previews.css";

const words = strings.previews;
const everyMinute = 60_000;
/** More than this in a second is not read. The page can send as many as it likes. */
const mostMessages = 50;
const mostEntries = 200;
const mostSteps = 50;
/** Of what is passed on at once. */
const mostTold = 50;
/** Several files are often written one after the other. */
const untilQuiet = 300;
const widths = ["phone", "tablet", "full"] as const;

const titleOf = (preview: Preview | null): string => (preview?.port != null ? words.ofPort(preview.port) : preview?.file ? words.of(nameOf(preview.file)) : words.title);

/** A preview at an address of its own. */
export function PreviewScreen({ id }: { id: string }) {
  const preview = usePreview(id);
  return <><ScreenHead title={titleOf(preview)} /><PreviewView id={id} isAlone /></>;
}
/** The same beside the conversation. */
export function PreviewPanel() {
  const id = useStore(previews, (state) => state.beside);
  const preview = usePreview(id);
  return <><PanelHead><h2><bdi>{titleOf(preview)}</bdi></h2></PanelHead>{id !== null && <PreviewView key={id} id={id} isAlone={false} />}</>;
}

function PreviewView({ id, isAlone }: { id: string; isAlone: boolean }) {
  const preview = usePreview(id);
  const place = useStore(previews, ({ programs }) => programs[id]);
  const online = useStore(link, ({ status }) => status === "open");
  const [problem, setProblem] = useState<string | null>(null);
  const isEnded = preview?.state === "ended";
  useEffect(() => {
    if (!online || isEnded) return undefined;
    const renew = (): void => void renewPreview(id).then(() => setProblem(null), (error: unknown) => {
      if (error instanceof RequestError && error.code === "disconnected") return;
      setProblem(error instanceof RequestError && error.code === "not-found" ? words.gone : explain(error));
    });
    renew();
    const timer = setInterval(renew, everyMinute);
    return () => clearInterval(timer);
  }, [id, online, isEnded]);
  // Opened again it is another one, at another address.
  const reopen = !preview ? undefined : preview.file !== null ? () => openPreview(preview.workspaceId, preview.file ?? "")
    // Only one that has stopped has last lines, and there is nothing to open then.
    : place && preview.port !== null && !preview.lastLines ? () => attempt(() => openProgram(place, preview.port ?? 0)) : undefined;
  if (isEnded || problem) return (
    <div className="preview-over">
      <Notice tone={isEnded ? "info" : "error"} action={reopen && <ActionButton small action={reopen}>{words.again}</ActionButton>}>{isEnded && preview?.port != null ? preview.why : (problem ?? words.gone)}</Notice>
      {preview?.lastLines && <><p className="help">{words.lastLines}</p><pre className="subject command-output" tabIndex={0} role="region" aria-label={words.lastLines}><code>{preview.lastLines}</code></pre></>}
    </div>
  );
  return preview?.address ? <PreviewFrame preview={preview} isAlone={isAlone} /> : <Loading label={words.opening} />;
}

/** The address of a path as the page knows it. A page can report any, so one that leads out of its own preview is none. */
function addressBelow(first: string, path: string): string | null {
  const url = new URL(first);
  const own = /^\/preview\/[^/]+/.exec(url.pathname)?.[0];
  if (own === undefined || !path.startsWith("/") || !URL.canParse(own + path, url.origin)) return null;
  const wanted = new URL(own + path, url.origin);
  return wanted.origin === url.origin && wanted.pathname.startsWith(`${own}/`) ? wanted.href : null;
}

function PreviewFrame({ preview, isAlone }: { preview: Preview; isAlone: boolean }) {
  const { id, workspaceId, address, file, port, scripts, why } = preview;
  const isProgram = port !== null, isWaiting = preview.state === "waiting";
  const isNarrow = useNarrow();
  const isTold = preview.conversationId !== null;
  const [width, setWidth] = useState<(typeof widths)[number]>("full");
  /** What is loaded. Another count loads it anew. */
  const [shown, setShown] = useState({ address, count: 0 });
  /** Where the page has been, as it says itself. The last is where it is. */
  const [steps, setSteps] = useState<string[]>([]);
  const [entries, setEntries] = useState<NonNullable<PreviewMessage["entries"]>>([]);
  const [isListed, setListed] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  // What it reports is gathered, so that a page that says much does not keep this one busy.
  useEffect(() => {
    let read = 0;
    let since = 0;
    let waiting: PreviewMessage[] = [];
    const take = (): void => {
      if (waiting.length === 0) return;
      const all = waiting;
      waiting = [];
      const more = all.flatMap((message) => message.entries ?? []);
      if (more.length > 0) setEntries((before) => [...before, ...more].slice(-mostEntries));
      const text = all.findLast((message) => message.text !== undefined)?.text;
      if (isTold && (more.length > 0 || text !== undefined)) reportPreview(id, more.slice(-mostTold), text);
      const paths = all.flatMap(({ path }) => (path !== undefined && addressBelow(address, path) !== null ? [path] : []));
      if (paths.length > 0) setSteps((before) => paths.reduce((list, path) => (list.at(-1) === path ? list : [...list, path]), before).slice(-mostSteps));
    };
    const listen = ({ source, data }: MessageEvent): void => {
      if (source === null || source !== frame.current?.contentWindow) return;
      if (performance.now() - since >= 1000) { since = performance.now(); read = 0; }
      if (read >= mostMessages) return;
      read += 1;
      const message = readPreviewMessage(data);
      if (message) waiting.push(message);
    };
    const timer = setInterval(take, 250);
    addEventListener("message", listen);
    return () => { clearInterval(timer); removeEventListener("message", listen); };
  }, [address, id, isTold]);

  const load = (path: string | undefined): void => {
    setEntries([]);
    setShown(({ count }) => ({ address: (path === undefined ? null : addressBelow(address, path)) ?? address, count: count + 1 }));
  };
  const reload = (): void => load(steps.at(-1));
  // A program that answers again, such as after it was started anew, is asked anew. Before it answers for the first time there is no page to show.
  const [before, setBefore] = useState({ isWaiting, isShown: !isWaiting });
  if (before.isWaiting !== isWaiting) {
    setBefore({ isWaiting, isShown: before.isShown || !isWaiting });
    if (!isWaiting && before.isShown) reload();
  }
  const back = (): void => {
    load(steps.at(-2));
    setSteps(steps.slice(0, -1));
  };
  const latest = useRef(reload);
  useEffect(() => { latest.current = reload; });
  const changes = useChanges(workspaceId, folderOf(file ?? ""));
  const seen = useRef(changes);
  useEffect(() => {
    // A server for development tells its page of changes by itself.
    if (isProgram || seen.current === changes) return undefined;
    const timer = setTimeout(() => { seen.current = changes; latest.current(); }, untilQuiet);
    return () => clearTimeout(timer);
  }, [changes, isProgram]);

  const count = (level: "error" | "warning"): number => entries.filter((entry) => entry.level === level).length;
  const errors = count("error"), warnings = count("warning");
  const stop = async (): Promise<void> => { await stopPreview(id); };
  return (
    <div className="preview">
      <p className="preview-warning" role="note">{isProgram ? words.programWarning : words.warning}</p>
      <div className="preview-bar">
        <IconButton small icon="chevronLeft" label={words.back} blocked={steps.length > 1 ? null : words.noBack} onClick={back} />
        <IconButton small icon="retry" label={words.reload} onClick={reload} />
        <code className="preview-path">{steps.at(-1) ?? `/${nameOf(file ?? "")}`}</code>
        {!isNarrow && (
          <span className="segments" role="group" aria-label={words.width}>
            {widths.map((each) => <Button key={each} small aria-pressed={width === each} onClick={() => setWidth(each)}>{words.widths[each]}</Button>)}
          </span>
        )}
        {!isAlone && <Button small look="quiet" onClick={() => go({ screen: "preview", id })}>{words.fullWindow}</Button>}
        <ActionButton small look="quiet" action={stop}>{words.stop}</ActionButton>
      </div>
      {isWaiting ? before.isShown && <p className="item-note" role="status">{why}</p> : !scripts && why && <p className="item-note">{why}</p>}
      <div className="preview-place">
        {!before.isShown ? <Loading label={why} /> : <iframe
          ref={frame} key={shown.count} className={`preview-frame preview-${isNarrow ? "full" : width}`} title={titleOf(preview)} src={shown.address}
          sandbox={isProgram ? "allow-scripts allow-forms" : "allow-scripts"} referrerPolicy="no-referrer"
        />}
      </div>
      {entries.length > 0 && (
        <div className="preview-reports">
          <p><span role="status">{[...(errors > 0 ? [words.errors(errors)] : []), ...(warnings > 0 ? [words.warnings(warnings)] : [])].join(", ") || words.reported}</span> <Button small look="quiet" aria-expanded={isListed} onClick={() => setListed(!isListed)}>{isListed ? words.hide : words.show}</Button></p>
          {isListed && <ol aria-label={words.reported} tabIndex={0}>{entries.map((entry, index) => <li key={index} className={`preview-entry preview-${entry.level}`}>{entry.text}</li>)}</ol>}
        </div>
      )}
    </div>
  );
}
