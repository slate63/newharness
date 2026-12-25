import type { PanelType, Result } from "@newharness/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isKnownLink } from "../conversation/known-links.ts";
import { LinkDialog } from "../conversation/link-dialog.tsx";
import { opensInBrowser } from "../host.ts";
import { call, explain } from "../state/calls.ts";
import { openConversation } from "../state/open-conversation.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import { useDark } from "../ui/theme.ts";
import { type FrameMessage, readFrameMessage } from "./frame-message.ts";
import { askForSheet, type Marked, useCanAsk } from "./mark-actions.tsx";
import { entriesSaved, usePageStore } from "./page-store.ts";
import type { Piece } from "./piece.ts";

const words = strings.panel;
const patience = 15_000;

type Address = Result<"panel.frame"> & { /** Everything it was drawn for apart from the text. */ look: string; mode: FrameMode; /** The text it was asked for. */ hash: string | undefined };
type FrameMode = "show" | "point";
/** Where the frame begins, so that a text that is drawn again while somebody writes does not jump to its top. */
const beginningAt = (url: string, at: number, canMark: boolean): string => {
  const given = [...(at > 0 ? [`at=${at}`] : []), ...(canMark ? ["mark=1"] : [])];
  return given.length ? `${url}#${given.join("&")}` : url;
};
/** `actions` draws what can be done with what is marked in a document. `onPointed` gets the part of a page that was tapped, with the hash of the text it was drawn from. */
export type Marking = { isPointing: boolean; actions?: (marked: Marked) => ReactNode; onPointed: (part: string, hash: string) => void; onEnd: () => void };

/**
 * Shows one item where it can do no harm: a sandboxed frame without an origin, whose page and rules come from the server.
 * The item's content never enters this page. With another `hash` it is drawn anew, and the frame before stays until the new one is ready.
 */
export function ItemFrame({ params, type, title, hash, marking }: { params: { conversationId: string; id: string; version?: number }; type: PanelType; title: string; hash?: string | undefined; /** Only for the newest version. */ marking?: Marking | undefined }) {
  /** The one that is seen, and behind it the one that takes its place. */
  const [frames, setFrames] = useState<Address[]>([]);
  const windows = useRef(new Map<string, HTMLIFrameElement>());
  const place = useRef(0);
  const drawnFor = useRef<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "problem">("loading");
  const [problem, setProblem] = useState<string | null>(null);
  const { conversationId, id, version } = params;
  // A model's own page is drawn by itself; it has nothing to report.
  const reports = type !== "html";
  const isDark = useDark();
  const [beganDark] = useState(isDark);
  // Loaded anew for another theme, a page would lose where the person is in it. It has its own colours anyway.
  const theme = (reports ? isDark : beganDark) ? "dark" : "light";
  const [asked, setAsked] = useState<string | null>(null);
  const wasRead = useWasRead(conversationId, reports);
  const newest = frames.at(-1);
  const mode: FrameMode = marking?.isPointing ? "point" : "show";
  const canMark = marking?.actions !== undefined;
  /** By the frame it was marked in, so that it goes with it. */
  const [marked, setMarked] = useState<(Piece & { url: string }) | null>(null);
  /** The frame whose page has said which part was tapped. It is asked once. */
  const pointedIn = useRef<string | null>(null);

  useEffect(() => {
    let wanted = true;
    const ask = () => call("panel.frame", { conversationId, id, theme, ...(mode === "point" && { mode }), ...(version !== undefined && { version }) });
    (reports ? ask() : entriesSaved(id).then(ask)).then(
      (found) => {
        if (!wanted) return;
        const look = JSON.stringify([conversationId, id, version, theme]);
        if (drawnFor.current !== look) { place.current = 0; setStatus("loading"); setProblem(null); }
        drawnFor.current = look;
        const next = { ...found, url: beginningAt(found.url, place.current, canMark), look, mode, hash };
        setFrames(([first]) => (first?.look === look ? [first, next] : [next]));
      },
      (error: unknown) => {
        if (!wanted) return;
        setStatus("problem");
        setProblem(explain(error));
      },
    );
    return () => {
      wanted = false;
    };
  }, [conversationId, id, version, theme, hash, mode, canMark, reports]);

  const isLive = !reports && newest?.scripts === true;
  // While the person points at a part, what is pressed is not meant for the page.
  const unkept = usePageStore(params, isLive ? newest.url : undefined, isLive && newest.keeps && newest.mode === "show" && version === undefined, windows);
  const canAsk = useCanAsk({ conversationId });

  /** The newest frame has something to show, so the one before goes. */
  const settle = (now: "ready" | "problem", why: string | null): void => {
    setFrames((all) => all.slice(-1));
    setStatus(now);
    setProblem(why);
    // The person has just asked to point at something in it, by the keyboard perhaps.
    if (newest?.mode === "point" && mode === "point") windows.current.get(newest.url)?.focus();
  };
  const settled = useRef(settle);
  useEffect(() => { settled.current = settle; });
  /** What a frame says about marking counts only from the one that is seen, and only as long as it is wanted. */
  const hearMark = (message: FrameMessage, from: string): void => {
    if (!marking || !newest || from !== newest.url || newest.mode !== mode) return;
    if (message.type === "marked" && canMark) {
      const isNone = message.from === message.to;
      setMarked(isNone ? null : { from: message.from, to: message.to, url: from });
      if (isNone && mode === "point") marking.onEnd();
    } else if (message.type === "pointed" && type === "html" && mode === "point" && pointedIn.current !== from) {
      pointedIn.current = from;
      if (message.part.trim() && newest.hash) marking.onPointed(message.part, newest.hash);
      marking.onEnd();
    }
  };
  const heardMark = useRef(hearMark);
  useEffect(() => { heardMark.current = hearMark; });

  // A model's own page is heard only while the person points at a part of it, and only about that.
  const isHeard = reports || newest?.mode === "point";
  useEffect(() => {
    if (!isHeard || !newest) return;
    const timer = reports ? setTimeout(() => { settled.current("problem", words.silent); }, patience) : undefined;
    const listen = (event: MessageEvent): void => {
      if (event.source === null) return;
      const from = [...windows.current].find(([, frame]) => frame.contentWindow === event.source)?.[0];
      if (from === undefined) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      if (message.type === "marked" || message.type === "pointed") heardMark.current(message, from);
      else if (!reports) return;
      else if (message.type === "scroll") place.current = message.at;
      else if (message.type === "link") {
        // Behind an open dialog nobody can click, so what the frame says then is not a click, and must not change what the dialog asks.
        if (document.querySelector("dialog[open]")) return;
        // In this same turn, because the browser takes the click in the frame for one here only for a moment.
        if (!wasRead.current(message.address) || !opensInBrowser(message.address)) setAsked((now) => now ?? message.address);
      } else if ((message.type === "ready" || message.type === "problem") && !("request" in message) && from === newest.url) {
        clearTimeout(timer);
        settled.current(message.type, message.type === "problem" ? message.message : null);
      }
    };
    addEventListener("message", listen);
    return () => {
      clearTimeout(timer);
      removeEventListener("message", listen);
    };
  }, [reports, isHeard, newest, wasRead]);

  return (
    <div className="item-view">
      {type === "html" && newest?.scripts === false && <p className="item-note">{newest.reason || words.noScripts}{canAsk && <> <Button small onClick={() => askForSheet(conversationId)}>{strings.items.entered.askSheet}</Button></>}</p>}
      {mode === "point" && <p className="item-note item-pointing"><span role="status">{type === "html" ? strings.items.marking.pointPage : strings.items.marking.pointBlocks}</span><Button small look="quiet" onClick={marking?.onEnd}>{strings.cancel}</Button></p>}
      {problem && <Notice tone="error">{problem}</Notice>}
      {status === "loading" && <Loading label={words.loading} />}
      {frames.length > 0 && (
        <div className="item-frames">
          {frames.map((address, index) => (
            <iframe
              key={address.url} ref={(element) => { if (element) windows.current.set(address.url, element); return () => { windows.current.delete(address.url); }; }}
              className={index > 0 ? "item-frame item-frame-next" : "item-frame"} aria-hidden={index > 0 || undefined} tabIndex={index > 0 ? -1 : undefined} title={title} src={address.url} sandbox="allow-scripts" referrerPolicy="no-referrer"
              onLoad={() => { if (!reports && address === newest) settle("ready", null); }}
            />
          ))}
        </div>
      )}
      {isLive && <p className="item-note item-below">{strings.items.entered.noPassword}{(unkept ?? newest.reason) && <> <span role="status">{unkept ?? newest.reason}</span></>}</p>}
      {marked && marked.url === newest?.url && newest.hash && <div className="mark-bar">{marking?.actions?.({ from: marked.from, to: marked.to, hash: newest.hash })}</div>}
      {asked !== null && <LinkDialog address={asked} why={strings.web.link.whyItem} onClose={() => setAsked(null)} />}
    </div>
  );
}

/** Whether an address is that of a page that was read in the conversation. It has to answer at once, so the pages are asked for ahead, and again after each step of the assistant. */
function useWasRead(conversationId: string, wanted: boolean) {
  const wasRead = useRef(isKnownLink([]));
  const steps = useStore(openConversation, ({ current }) => (current?.id === conversationId ? current.events.filter(({ kind }) => kind === "tool").length : 0));
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    // While they are not known, every link asks.
    call("web.pages", { conversationId }).then((pages) => { if (current) wasRead.current = isKnownLink(pages.flatMap((page) => (page.state === "read" ? page.address : []))); }, () => undefined);
    return () => { current = false; };
  }, [conversationId, wanted, steps]);
  return wasRead;
}
