import type { WebSource } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { safeLink } from "../markdown/parse.ts";
import { call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { formatWhen } from "../ui/format.ts";
import { Loading, Notice } from "../ui/parts.tsx";
import { Popover } from "../ui/popover.tsx";
import "../styles/web.css";

const words = strings.web.sources;

/** What the check found, in words. It shows where to look, and never says that a statement is right. */
function doubt({ check, number, missing }: WebSource): string {
  switch (check) {
    case "no-page": return words.noPage(number);
    case "not-read": return words.notRead;
    case "missing": return words.missing(missing.join(", "));
    case "ok": return "";
  }
}

/** The number of a page in a reply. It opens what is known of the page, without anything being asked of its site. */
export function PageNumber({ conversationId, source }: { conversationId: string; source: WebSource }) {
  const { number, site, title, readAt, quote, check } = source;
  const [showsText, setShowsText] = useState(false);
  const problem = doubt(source), address = safeLink(source.address);
  const name = [words.page(number), title || site, problem].filter(Boolean).join(", ");
  return (
    <>
      <Popover label={name} button={{ small: true, className: problem ? "page-number page-number-doubt" : "page-number", "aria-label": name, hint: problem || title || site, children: <>{number}{problem && <span aria-hidden="true">?</span>}</> }}>
        {(close) => (
          <div className="page-source">
            <p><strong><bdi>{title || site || words.page(number)}</bdi></strong></p>
            {site && <p className="help"><bdi>{site}</bdi>{readAt && <><br />{words.read(formatWhen(readAt))}</>}</p>}
            {problem && <Notice tone="warn">{problem}{check === "missing" && <p className="help">{words.missingHelp}</p>}</Notice>}
            {quote && <div><p className="help">{words.passage}</p><blockquote dir="auto">{quote}</blockquote></div>}
            {(address || readAt) && (
              <div className="page-actions">
                {address && <a className="button button-small" href={address} target="_blank" rel="noopener noreferrer">{words.open}</a>}
                {readAt && <Button small needsServer onClick={() => { close(); setShowsText(true); }}>{words.saved}</Button>}
              </div>
            )}
          </div>
        )}
      </Popover>
      {/* Not in the middle of the reply, whose styles are for text. */}
      {showsText && createPortal(<SavedText conversationId={conversationId} number={number} onClose={() => setShowsText(false)} />, document.body)}
    </>
  );
}

/** The page as the assistant read it, as plain text: nothing in it is drawn or can be followed. */
function SavedText({ conversationId, number, onClose }: { conversationId: string; number: number; onClose: () => void }) {
  const [state, setState] = useState<{ text?: string; problem?: string }>({});
  useEffect(() => {
    let wanted = true;
    call("web.pageText", { conversationId, number }).then(({ text }) => { if (wanted) setState({ text }); }, (error: unknown) => { if (wanted) setState({ problem: explain(error) }); });
    return () => { wanted = false; };
  }, [conversationId, number]);
  return (
    <Dialog wide title={words.page(number)} onClose={onClose}>
      {state.problem !== undefined ? <Notice tone="error">{state.problem}</Notice> : state.text === undefined ? <Loading /> : <pre className="subject page-text" dir="auto" tabIndex={0} role="region" aria-label={words.page(number)}>{state.text}</pre>}
    </Dialog>
  );
}

/** Below a reply: each page it names that exists. The badge is a letter, because loading a site's icon would contact the site. */
export function WebSources({ sources }: { sources: readonly WebSource[] }) {
  const pages = sources.filter(({ check }) => check !== "no-page").toSorted((a, b) => a.number - b.number);
  if (pages.length === 0) return null;
  return (
    <div className="web-sources">
      <strong>{strings.chat.sources}</strong>
      <ul aria-label={strings.chat.sources}>
        {pages.map(({ number, site, title, address, check }) => {
          const link = safeLink(address), name = <bdi>{title || site}</bdi>;
          return (
            <li key={number}>
              <span className="site-badge" aria-hidden="true">{[...site][0]?.toUpperCase()}</span>
              <span><span className="web-number">[{number}]</span> {link ? <a href={link} target="_blank" rel="noopener noreferrer">{name}</a> : name}{title && <> <bdi className="help">{site}</bdi></>}{check === "not-read" && <span className="help"> ({words.onlyFound})</span>}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
