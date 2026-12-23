import type { Conversation } from "@newharness/protocol";
import { createContext, useMemo, useState, type ReactNode } from "react";
import type { OpenConversation } from "../state/open-conversation.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { asksBeforeLinks, isKnownLink, knownLinks } from "./known-links.ts";
import "../styles/web.css";

const words = strings.web.link;

/** What the text of the model does with a link it draws: open it as usual when it is known, else ask first. Without rules every link opens as usual. */
export type LinkRules = { known: (address: string) => boolean; ask: (address: string) => void } | null;
export const LinkRules = createContext<LinkRules>(null);

/** Shows the whole address before anything is sent to its site. `why` says where the link stands when that is not the text of a conversation. */
export function LinkDialog({ address, why = words.why, onClose }: { address: string; why?: string; onClose: () => void }) {
  const open = (): void => {
    window.open(address, "_blank", "noopener,noreferrer");
    onClose();
  };
  return (
    <Dialog title={words.title} onClose={onClose}>
      <p>{why}</p>
      <pre className="subject" tabIndex={0} role="region" aria-label={words.address}><code>{address}</code></pre>
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button look="primary" onClick={open}>{strings.open}</Button>
      </div>
    </Dialog>
  );
}

/** Sets the rules for everything that is drawn in or about a conversation. */
export function LinkGuard({ opened, conversation: { web, webText, fromJob }, children }: { opened: OpenConversation; conversation: Conversation; children: ReactNode }) {
  const { events, head, jobId } = opened;
  const [asked, ask] = useState<string | null>(null);
  const helpersAtWork = opened.helpers !== undefined;
  const asks = useMemo(() => asksBeforeLinks({ web, webText }, events, head, helpersAtWork), [web, webText, events, head, helpersAtWork]);
  // As one text, so that what is drawn already stays as it is until another address is known.
  const known = useMemo(() => (asks ? JSON.stringify([...new Set(knownLinks(events, head, jobId !== null, fromJob))]) : null), [asks, events, head, jobId, fromJob]);
  const rules = useMemo(() => (known === null ? null : { known: isKnownLink(JSON.parse(known) as string[]), ask }), [known]);
  return (
    <LinkRules value={rules}>
      {children}
      {asked !== null && <LinkDialog address={asked} onClose={() => ask(null)} />}
    </LinkRules>
  );
}
