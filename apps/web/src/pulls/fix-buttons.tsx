import type { Pull, PullThread } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { loadPulls, putPull, pulls, standsOn } from "../state/pulls.ts";
import { go, routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { CommitDialog } from "./commit-dialog.tsx";

const words = strings.pulls.fix;
/** As many as the server takes at once. */
const mostChecks = 5, mostRemarks = 50;

/** Why nothing can be given to the agent now, or null. */
function useFixBlock(pull: Pull): string | null {
  const workspace = useWorkspace(pull.workspaceId);
  if (!workspace) return strings.workspaces.gone;
  if (pull.fixing?.alone) return words.isAlone;
  return standsOn(pull, workspace) ? null : words.elsewhere;
}
async function send(pull: Pull, given: { checkIds?: string[]; commentIds?: string[] }): Promise<void> {
  await attempt(async () => {
    const { conversationId } = await call("pulls.fix", { id: pull.id, checkIds: given.checkIds ?? [], commentIds: given.commentIds ?? [] });
    go({ screen: "conversation", id: conversationId });
  });
}

/** Gives the failed checks with their logs to agent work. */
export function FixChecks({ pull }: { pull: Pull }) {
  const blocked = useFixBlock(pull), failed = pull.checks.filter(({ state }) => state === "failed");
  if (pull.state !== "open" || !failed.length) return null;
  return <div className="row-actions"><ActionButton small icon="agent" blocked={blocked} action={() => send(pull, { checkIds: failed.slice(0, mostChecks).map(({ id }) => id) })}>{words.checks}</ActionButton></div>;
}
/** The remarks of the people who may write to the repository. */
export function FixThread({ pull, thread }: { pull: Pull; thread: PullThread }) {
  const blocked = useFixBlock(pull), ids = thread.comments.filter(({ trusted }) => trusted).slice(-mostRemarks).map(({ id }) => id);
  return pull.state === "open" && ids.length > 0 ? <ActionButton small look="quiet" icon="agent" blocked={blocked} action={() => send(pull, { commentIds: ids })}>{words.remarks}</ActionButton> : null;
}
/** A remark of anybody else goes only by itself, after a click on it. */
export function FixStranger({ pull, commentId, author }: { pull: Pull; commentId: string; author: string }) {
  const blocked = useFixBlock(pull);
  return pull.state === "open" ? <ActionButton small look="quiet" icon="agent" blocked={blocked} hint={words.strangerHint} aria-label={words.strangerLabel(author)} action={() => send(pull, { commentIds: [commentId] })}>{words.stranger}</ActionButton> : null;
}

/** Lets the agent go on without a click for each round. The server asks for the password. */
export function FixAlone({ pull }: { pull: Pull }) {
  const { id, state, fromFork, fixing, head, watching, conversationId } = pull;
  const workspace = useWorkspace(pull.workspaceId);
  const [asking, setAsking] = useState(false);
  if (state !== "open" || fromFork) return null;
  const isOn = fixing?.alone ?? false;
  const set = (on: boolean): Promise<unknown> => attempt(async () => putPull(await call("pulls.watch", { id, on: on || watching, fixAlone: on })));
  const work = conversationId && <a href={routeAddress({ screen: "conversation", id: conversationId })}>{words.toWork}</a>;
  return (
    <>
      <Switch label={words.alone} help={words.aloneHelp} checked={isOn} blocked={!isOn && !standsOn(pull, workspace) ? words.elsewhere : null} onChange={(on) => { if (on) setAsking(true); else return set(false); }} />
      {isOn && fixing && fixing.round > 0 && <p className="help">{words.round(fixing.round)} {work}</p>}
      {fixing?.ended && <Notice tone="warn"><bdi>{fixing.ended}</bdi> {work}</Notice>}
      {asking && <ConfirmDialog title={words.alone} text={words.aloneText(head)} action={words.aloneAction} onClose={() => setAsking(false)} onConfirm={() => { setAsking(false); void set(true); }} />}
    </>
  );
}

/** In agent work that a pull request belongs to: what it changed can go there. */
export function PushOffer({ conversationId, workspaceId }: { conversationId: string; workspaceId: string }) {
  const workspace = useWorkspace(workspaceId);
  const pull = useStore(pulls, ({ byId }) => Object.values(byId).find((each) => each.conversationId === conversationId && each.state === "open" && !each.fromFork) ?? null);
  const [isOpen, setOpen] = useState(false);
  const isAsked = workspace?.kind === "clone" && (workspace.git?.changed ?? 0) > 0;
  useEffect(() => { if (isAsked) void attempt(() => loadPulls(workspaceId), () => undefined); }, [isAsked, workspaceId]);
  if (!pull || pull.fixing?.alone || !workspace?.git?.changed || !standsOn(pull, workspace)) return null;
  return (
    <>
      <Notice icon="branch" action={<Button small needsServer blocked={workspace.busy ? strings.workspaces.gitBusy : null} onClick={() => setOpen(true)}>{strings.pulls.commit.andPush}</Button>}>
        {words.offer} <a href={routeAddress({ screen: "pull", id: pull.id })}><bdi>{strings.pulls.page.name(pull.number, pull.title)}</bdi></a>
      </Notice>
      {isOpen && <CommitDialog workspaceId={workspaceId} pull={pull} onClose={() => setOpen(false)} />}
    </>
  );
}
