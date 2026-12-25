import type { SharedCopy } from "@newharness/protocol";
import { useMemo, useState } from "react";
import { LinkDialog, LinkRules } from "../conversation/link-dialog.tsx";
import { Markdown } from "../markdown/markdown.tsx";
import { strings } from "../strings.ts";
import { formatWhen } from "../ui/format.ts";

const words = strings.shares;

/** The messages of a copy, drawn like any reply: as sanitised Markdown. What the person wrote is plain text, as in a chat. Every link asks first, because somebody else's chat put it there. */
export function CopyMessages({ copy }: { copy: Pick<SharedCopy, "messages" | "by"> }) {
  const [asked, ask] = useState<string | null>(null);
  const rules = useMemo(() => ({ known: () => false, ask }), []);
  if (!copy.messages.length) return <p className="empty">{words.noText}</p>;
  return (
    <LinkRules value={rules}>
      <div className="share-messages">
        {copy.messages.map(({ role, text, at, leftOut }, index) => {
          const name = role === "user" ? copy.by : words.assistant;
          return (
            <article key={index} className={role === "user" ? "message message-user" : "message"} aria-label={name}>
              <header className="message-head"><strong dir="auto">{name}</strong><time dateTime={at}>{formatWhen(at)}</time></header>
              {role === "user" ? <p className="user-text" dir="auto">{text}</p> : <Markdown text={text} />}
              {leftOut.map((what) => <p key={what} className="quiet-note" role="note">{what}</p>)}
            </article>
          );
        })}
      </div>
      {asked !== null && <LinkDialog address={asked} why={words.why} onClose={() => ask(null)} />}
    </LinkRules>
  );
}
