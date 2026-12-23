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

/**
 * Shows one item where it can do no harm: a sandboxed frame without an origin, whose page and rules come from the server.
 * The item's content never enters this page.
 */
export function ItemFrame({ params, type, title }: { params: { conversationId: string; id: string; version?: number }; type: PanelType; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [address, setAddress] = useState<Result<"panel.frame"> | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "problem">("loading");
  const [problem, setProblem] = useState<string | null>(null);
  const { conversationId, id, version } = params;
  const theme = useDark() ? "dark" : "light";
  // A model's own page is drawn by itself; it has nothing to report and is not listened to.
  const reports = type !== "html";
  const [asked, setAsked] = useState<string | null>(null);
  const wasRead = useWasRead(conversationId, reports);

  useEffect(() => {
    let wanted = true;
    call("panel.frame", { conversationId, id, theme, ...(version !== undefined && { version }) }).then(
      (found) => {
        if (!wanted) return;
        setStatus("loading");
        setProblem(null);
        setAddress(found);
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
  }, [conversationId, id, version, theme]);

  useEffect(() => {
    if (!reports || !address) return;
    const timer = setTimeout(() => {
      setStatus((now) => (now === "loading" ? "problem" : now));
      setProblem((now) => now ?? words.silent);
    }, patience);
    const listen = (event: MessageEvent): void => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      if (message.type === "link") {
        // Behind an open dialog nobody can click, so what the frame says then is not a click, and must not change what the dialog asks.
        if (document.querySelector("dialog[open]")) return;
        // In this same turn, because the browser takes the click in the frame for one here only for a moment.
        if (!wasRead.current(message.address) || !opensInBrowser(message.address)) setAsked((now) => now ?? message.address);
        return;
      }
      clearTimeout(timer);
      setStatus(message.type);
      setProblem(message.type === "problem" ? message.message : null);
    };
    addEventListener("message", listen);
    return () => {
      clearTimeout(timer);
      removeEventListener("message", listen);
    };
  }, [reports, address, wasRead]);

  return (
    <div className="item-view">
      {type === "html" && address?.scripts === false && <p className="item-note">{address.reason || words.noScripts}</p>}
      {problem && <Notice tone="error">{problem}</Notice>}
      {status === "loading" && <Loading label={words.loading} />}
      {address && (
        <iframe
          key={address.url} ref={frame} className="item-frame" title={title} src={address.url} sandbox="allow-scripts" referrerPolicy="no-referrer"
          onLoad={() => { if (!reports) setStatus("ready"); }}
        />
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
