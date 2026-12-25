import type { Result, SharedCopy } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { LinkDialog } from "../conversation/link-dialog.tsx";
import { readFrameMessage } from "../panel/frame-message.ts";
import { call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import { useDark } from "../ui/theme.ts";

const words = strings.shares;

/**
 * One item of a shared copy, in the same frame without an origin that shows every item. A page of somebody else runs its script only once the
 * person asked for it, and only this version of it: another one asks again.
 */
export function SharedFrame({ id, kind, index, item, revision }: { id: string; kind: SharedCopy["kind"]; index: number; item: SharedCopy["items"][number]; revision: number }) {
  const [address, setAddress] = useState<Result<"shares.frame"> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [runs, setRuns] = useState<number | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const theme = useDark() ? "dark" : "light";
  const isPage = item.type === "html";
  const scripts = runs === revision;
  useEffect(() => {
    let wanted = true;
    call("shares.frame", { id, index, theme, scripts }).then((found) => { if (wanted) { setAddress(found); setProblem(null); } }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, [id, index, theme, scripts, revision]);
  // The page of somebody else is not listened to. The rest is drawn by the app's own viewer, which passes on a click on a link.
  useEffect(() => {
    if (isPage) return;
    const listen = (event: MessageEvent): void => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return;
      const message = readFrameMessage(event.data);
      if (message?.type === "problem") setProblem(message.message);
      // Behind an open dialog nobody can click.
      else if (message?.type === "link" && !document.querySelector("dialog[open]")) setAsked(message.address);
    };
    addEventListener("message", listen);
    return () => removeEventListener("message", listen);
  }, [isPage]);
  const title = item.title || strings.panel.untitled;
  return (
    <div className="share-item">
      {isPage && address && (
        <div className="share-run">
          {address.scripts ? <p role="status">{words.notKept[kind]}</p> : address.reason ? <p>{address.reason}</p> : <><p>{words.runHelp}</p><Button small icon="play" needsServer onClick={() => setRuns(revision)}>{words.runScript}</Button></>}
        </div>
      )}
      {problem && <Notice tone="error">{problem}</Notice>}
      {!address && !problem && <Loading />}
      {address && <iframe ref={frame} key={address.url} className="item-frame" title={title} src={address.url} sandbox="allow-scripts" referrerPolicy="no-referrer" />}
      {asked !== null && <LinkDialog address={asked} why={words.why} onClose={() => setAsked(null)} />}
    </div>
  );
}
