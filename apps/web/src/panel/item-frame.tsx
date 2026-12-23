import type { PanelType, Result } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { isKnownLink } from "../conversation/known-links.ts";
import { LinkDialog } from "../conversation/link-dialog.tsx";
import { opensInBrowser } from "../host.ts";
import { call, explain } from "../state/calls.ts";
import { openConversation } from "../state/open-conversation.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Loading, Notice } from "../ui/parts.tsx";
import { useDark } from "../ui/theme.ts";
import { readFrameMessage } from "./frame-message.ts";

const words = strings.panel;
const patience = 15_000;

type Address = Result<"panel.frame"> & { /** Everything it was drawn for apart from the text. */ look: string };
/** Where the frame begins, so that a text that is drawn again while somebody writes does not jump to its top. */
const beginningAt = (url: string, at: number): string => (at > 0 ? `${url}#at=${at}` : url);

/**
 * Shows one item where it can do no harm: a sandboxed frame without an origin, whose page and rules come from the server.
 * The item's content never enters this page. With another `hash` it is drawn anew, and the frame before stays until the new one is ready.
 */
export function ItemFrame({ params, type, title, hash }: { params: { conversationId: string; id: string; version?: number }; type: PanelType; title: string; hash?: string | undefined }) {
  /** The one that is seen, and behind it the one that takes its place. */
  const [frames, setFrames] = useState<Address[]>([]);
  const windows = useRef(new Map<string, HTMLIFrameElement>());
  const place = useRef(0);
  const drawnFor = useRef<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "problem">("loading");
  const [problem, setProblem] = useState<string | null>(null);
  const { conversationId, id, version } = params;
  const theme = useDark() ? "dark" : "light";
  // A model's own page is drawn by itself; it has nothing to report and is not listened to.
  const reports = type !== "html";
  const [asked, setAsked] = useState<string | null>(null);
  const wasRead = useWasRead(conversationId, reports);
  const newest = frames.at(-1);

  useEffect(() => {
    let wanted = true;
    call("panel.frame", { conversationId, id, theme, ...(version !== undefined && { version }) }).then(
      (found) => {
        if (!wanted) return;
        const look = JSON.stringify([conversationId, id, version, theme]);
        if (drawnFor.current !== look) { place.current = 0; setStatus("loading"); setProblem(null); }
        drawnFor.current = look;
        const next = { ...found, url: beginningAt(found.url, place.current), look };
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
  }, [conversationId, id, version, theme, hash]);

  /** The newest frame has something to show, so the one before goes. */
  const settle = (now: "ready" | "problem", why: string | null): void => {
    setFrames((all) => all.slice(-1));
    setStatus(now);
    setProblem(why);
  };
  const settled = useRef(settle);
  useEffect(() => { settled.current = settle; });

  useEffect(() => {
    if (!reports || !newest) return;
    const timer = setTimeout(() => { settled.current("problem", words.silent); }, patience);
    const listen = (event: MessageEvent): void => {
      if (event.source === null) return;
      const from = [...windows.current].find(([, frame]) => frame.contentWindow === event.source)?.[0];
      if (from === undefined) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      if (message.type === "scroll") place.current = message.at;
      else if (message.type === "link") {
        // Behind an open dialog nobody can click, so what the frame says then is not a click, and must not change what the dialog asks.
        if (document.querySelector("dialog[open]")) return;
        // In this same turn, because the browser takes the click in the frame for one here only for a moment.
        if (!wasRead.current(message.address) || !opensInBrowser(message.address)) setAsked((now) => now ?? message.address);
      } else if (message.type !== "made" && !("request" in message) && from === newest.url) {
        clearTimeout(timer);
        settled.current(message.type, message.type === "problem" ? message.message : null);
      }
    };
    addEventListener("message", listen);
    return () => {
      clearTimeout(timer);
      removeEventListener("message", listen);
    };
  }, [reports, newest, wasRead]);

  return (
    <div className="item-view">
      {type === "html" && newest?.scripts === false && <p className="item-note">{newest.reason || words.noScripts}</p>}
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
