import type { MemoryProposal } from "@newharness/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { announce } from "../state/announcer.ts";
import { attempt } from "../state/calls.ts";
import { decide, memory } from "../state/memory.ts";
import { useProject } from "../state/projects.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.memory;

/** The proposals a conversation led to. They are announced, wait above the message box, and never take the focus. */
export function ConversationProposals({ id }: { id: string }) {
  const all = useStore(memory, (state) => state.proposals);
  const own = useMemo(() => all.filter((proposal) => proposal.conversationId === id), [all, id]);
  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const proposal of own) {
      if (announced.current.has(proposal.id)) continue;
      announced.current.add(proposal.id);
      announce(proposal.helper ? words.announceHelper(proposal.helper, proposal.text) : words.announce(proposal.text));
    }
  }, [own]);
  if (own.length === 0) return null;
  return <section className="proposals" aria-label={words.proposals}>{own.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} inConversation />)}</section>;
}

export function ProposalCard({ proposal, inConversation = false }: { proposal: MemoryProposal; inConversation?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const project = useProject(proposal.projectId);
  const question = proposal.helper ? words.askHelper(proposal.helper) : proposal.scope === "everywhere" ? words.askEverywhere : inConversation || !project ? words.askThisProject : words.askProject(project.name);
  const answer = (keep: boolean, wording?: string): Promise<unknown> =>
    attempt(async () => {
      await decide(proposal, keep, wording);
      // The card goes away with its buttons, so the focus moves on instead of being lost.
      document.querySelector<HTMLElement>(inConversation ? ".composer textarea" : "#proposals")?.focus({ preventScroll: true });
    });
  return (
    <div className="proposal" role="group" aria-label={question}>
      <p className="proposal-question">{question}</p>
      {text === null ? (
        <>
          <p className="proposal-text">{proposal.text}</p>
          <div className="card-actions">
            <ActionButton small look="primary" action={() => answer(true)}>{words.keep}</ActionButton>
            <Button small needsServer onClick={() => setText(proposal.text)}>{words.editFirst}</Button>
            <ActionButton small action={() => answer(false)}>{words.discard}</ActionButton>
          </div>
        </>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); if (text.trim()) void answer(true, text.trim()); }}>
          <TextField label={words.addLabel} value={text} onChange={setText} maxLength={500} autoFocus />
          <div className="card-actions">
            <Button small type="submit" look="primary" needsServer blocked={text.trim() ? null : strings.passwords.required}>{words.keepEdited}</Button>
            <Button small onClick={() => setText(null)}>{strings.cancel}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
