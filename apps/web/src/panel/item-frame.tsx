import type { PanelType, Result } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { call, explain } from "../state/calls.ts";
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
      clearTimeout(timer);
      setStatus(message.type);
      setProblem(message.type === "problem" ? message.message : null);
    };
    addEventListener("message", listen);
    return () => {
      clearTimeout(timer);
      removeEventListener("message", listen);
    };
  }, [reports, address]);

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
    </div>
  );
}
