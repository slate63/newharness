import "../styles/starts.css";
import type { Start, StartDraft } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { connectors } from "../state/connectors.ts";
import { useProject } from "../state/projects.ts";
import { chosenIn, deleteStart, type MadeSecret, newSecret, saveStart, useStarts } from "../state/starts.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { formatFull, formatWhen } from "../ui/format.ts";
import { ActionButton, Loading } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { describeWhen } from "./plan-words.ts";
import { StartDialog } from "./start-dialog.tsx";
import { StartHistory } from "./start-history.tsx";
import { SecretDialog } from "./start-secret.tsx";

const words = strings.starts;

/** All work that begins by itself, on the screen of the jobs. */
export function StartsPart() {
  const list = useStarts();
  const [open, setOpen] = useState<{ start: Start | null } | null>(null);
  const [made, setMade] = useState<{ start: Start; made: MadeSecret } | null>(null);
  const makeSecret = async (start: Start): Promise<void> => {
    // Closing the question for the password leaves the start without a secret, and it says nowhere else that nobody can call it.
    if (!(await attempt(async () => { setMade({ start, made: await newSecret(start.id) }); return true; }))) showToast("info", words.secret.later);
  };
  const before = open?.start;
  return (
    <section aria-label={words.title}>
      <div className="part-head starts-head">
        <div><h2>{words.title}</h2><p className="help">{words.lead}</p></div>
        <Button icon="plus" needsServer aria-label={words.createTitle} onClick={() => setOpen({ start: null })}>{words.create}</Button>
      </div>
      {!list ? <Loading /> : list.length === 0 ? <p className="empty">{words.none}</p> : <ul className="rows">{list.map((start) => <StartRow key={start.id} start={start} onEdit={() => setOpen({ start })} onSecret={(next) => setMade({ start, made: next })} />)}</ul>}
      {open && <StartDialog start={open.start} onClose={() => setOpen(null)} onSaved={(start) => { if (start.when.kind === "address" && before?.when.kind !== "address") void makeSecret(start); }} />}
      {made && <SecretDialog {...made} onClose={() => setMade(null)} />}
    </section>
  );
}

function StartRow({ start, onEdit, onSecret }: { start: Start; onEdit: () => void; onSecret: (made: MadeSecret) => void }) {
  const { id, name, enabled, when, nextRunAt, last, problem } = start;
  const [asking, setAsking] = useState<"history" | "secret" | "delete" | null>(null);
  const account = useStore(connectors, (state) => (when.kind === "mail" ? state.list?.find((each) => each.id === when.accountId)?.name : undefined));
  const watched = useWorkspace(when.kind === "files" ? when.workspaceId : null);
  const close = (): void => setAsking(null);
  const runNow = (): Promise<unknown> => attempt(async () => {
    const run = await call("starts.runNow", { id });
    if (run.state === "failed") showToast("error", run.reason);
  });
  const said = last && ["skipped", "missed", "refused", "failed", "waiting"].includes(last.state) ? last.reason : "";
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{name}</h3>
        <p>{describeWhen(when, { account, workspace: watched?.name })}{when.kind === "repeat" && <> <span className="help">({when.timeZone.replaceAll("_", " ")})</span></>}</p>
        <p className="facts">
          <Does does={start.does} />
          {!enabled ? <span>{strings.jobs.off}</span> : nextRunAt && <span>{strings.jobs.next(formatFull(nextRunAt))}</span>}
          <span>{last ? words.last(words.states[last.state], formatWhen(last.at)) : words.neverRan}</span>
        </p>
        {problem ? <p className="problem">{problem}</p> : said && <p className="help">{said}</p>}
      </div>
      <div className="row-actions">
        <ActionButton small aria-label={`${strings.jobs.runNow}: ${name}`} action={runNow}>{strings.jobs.runNow}</ActionButton>
        <Button small needsServer aria-label={`${words.history}: ${name}`} onClick={() => setAsking("history")}>{words.history}</Button>
        <Button small needsServer aria-label={`${strings.edit}: ${name}`} onClick={onEdit}>{strings.edit}</Button>
        <Switch hideLabel label={strings.jobs.use(name)} checked={enabled} onChange={(on) => attempt(() => saveStart({ id, start: { ...chosenIn(start), enabled: on } }))} />
        <Popover menu label={words.more(name)} button={{ icon: "more", look: "quiet", small: true, "aria-label": words.more(name) }}>
          {(closeMenu) => (
            <>
              {when.kind === "address" && <MenuItem onSelect={() => { closeMenu(); setAsking("secret"); }}>{words.newSecret}</MenuItem>}
              <MenuItem onSelect={() => { closeMenu(); setAsking("delete"); }}>{strings.jobs.delete}</MenuItem>
            </>
          )}
        </Popover>
      </div>
      {asking === "history" && <StartHistory start={start} onClose={close} />}
      {asking === "secret" && <ConfirmDialog danger title={words.newSecretTitle} text={words.newSecretText} action={words.newSecret} onClose={close} onConfirm={() => { close(); void attempt(async () => onSecret(await newSecret(id))); }} />}
      {asking === "delete" && <ConfirmDialog danger title={words.deleteTitle} text={`${words.deleteText(name)}${when.kind === "address" ? ` ${words.deleteAddress}` : ""}`} action={strings.jobs.delete} onClose={close} onConfirm={() => { close(); void attempt(() => deleteStart(id)); }} />}
    </li>
  );
}

/** What it does, and where. */
function Does({ does }: { does: StartDraft["does"] }) {
  const workspace = useWorkspace(does.kind === "agent" ? does.workspaceId : null);
  const project = useProject(does.kind === "chat" ? does.projectId : null);
  switch (does.kind) {
    case "agent": return <><span>{words.does.agent}</span><span>{workspace?.name ?? strings.jobs.workspaceGone}</span><span>{strings.agent.modes[does.mode]}</span></>;
    case "chat": return <><span>{words.does.chat}</span>{does.projectId !== null && <span>{project?.name ?? words.projectGone}</span>}</>;
    case "research": return <span>{words.does.research}</span>;
    case "tell": return <span>{words.tells}</span>;
  }
}
