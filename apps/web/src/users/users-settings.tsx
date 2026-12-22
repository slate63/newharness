import type { Result, Role } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { Part } from "../settings/part.tsx";
import { attempt, call, explain } from "../state/calls.ts";
import { serverInfo } from "../state/server-info.ts";
import { onUsersChanged } from "../state/users.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { formatBytes, formatFull } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { CodeDialog, CreateUserDialog, DeleteUserDialog, InviteDialog, type OneTimeCode } from "./user-dialogs.tsx";

const words = strings.users;
type Person = Result<"users.list">[number];
type Invitation = Result<"users.invitations">[number];

/** Accounts on this server. There is no way here to see what anybody wrote or keeps. */
export function UsersSettings() {
  const [state, setState] = useState<{ people: Person[] | null; invitations: Invitation[]; problem: string | null }>({ people: null, invitations: [], problem: null });
  const [dialog, setDialog] = useState<"create" | "invite" | null>(null);
  const [code, setCode] = useState<OneTimeCode | null>(null);
  const load = useCallback((): void => {
    Promise.all([call("users.list", {}), call("users.invitations", {})]).then(
      ([people, invitations]) => setState({ people, invitations, problem: null }),
      (error: unknown) => setState((previous) => ({ ...previous, problem: explain(error) })),
    );
  }, []);
  useEffect(() => {
    load();
    return onUsersChanged(load);
  }, [load]);
  const { people, invitations, problem } = state;
  return (
    <>
      <Part title={words.people} help={words.peopleHelp} action={<span className="row-actions"><Button small icon="plus" needsServer onClick={() => setDialog("invite")}>{words.invite}</Button><Button small needsServer onClick={() => setDialog("create")}>{words.create}</Button></span>}>
        {problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{problem}</Notice>}
        {!people && !problem && <Loading />}
        <ul className="rows">{people?.map((person) => <PersonRow key={person.id} person={person} onCode={setCode} onChanged={load} />)}</ul>
      </Part>
      <Part title={words.invitations} help={words.invitationsHelp}>
        {invitations.length === 0 && <p className="empty">{words.noInvitations}</p>}
        <ul className="rows">
          {invitations.map((invitation) => (
            <li key={invitation.id} className="row-card">
              <div className="row-main"><p className="download-name">{words.invitationFor(words.roles[invitation.role])}</p><p className="facts"><span>{words.expires(formatFull(invitation.expiresAt))}</span></p></div>
              <ActionButton small action={() => attempt(async () => { await call("users.withdrawInvitation", { id: invitation.id }); load(); })}>{words.withdraw}</ActionButton>
            </li>
          ))}
        </ul>
      </Part>
      {dialog === "create" && <CreateUserDialog onClose={() => setDialog(null)} onCreated={load} />}
      {dialog === "invite" && <InviteDialog onClose={() => setDialog(null)} onCode={(made) => { setDialog(null); setCode(made); load(); }} />}
      {code && <CodeDialog code={code} onClose={() => setCode(null)} />}
    </>
  );
}

function PersonRow({ person, onCode, onChanged }: { person: Person; onCode: (code: OneTimeCode) => void; onChanged: () => void }) {
  const [asking, setAsking] = useState<"role" | "disable" | "sessions" | "reset" | "factor" | "delete" | null>(null);
  const me = useStore(serverInfo, (state) => state.info?.user.id);
  const { id, username, role, disabled, secondFactor, sessions, storageBytes } = person;
  const isMe = id === me;
  const other: Role = role === "administrator" ? "member" : "administrator";
  const run = async (work: () => Promise<unknown>): Promise<void> => {
    await attempt(work);
    setAsking(null);
    onChanged();
  };
  const confirm = {
    role: { title: words.roleTitle(username, words.roles[other]), text: other === "administrator" ? words.toAdministrator : words.toMember, action: words.changeRole, run: () => call("users.update", { id, role: other }) },
    disable: { title: disabled ? words.enableTitle(username) : words.disableTitle(username), text: disabled ? words.enableText : words.disableText, action: disabled ? words.enable : words.disable, run: () => call("users.update", { id, disabled: !disabled }) },
    sessions: { title: words.sessionsTitle(username), text: words.sessionsText, action: words.endSessions, run: async () => { await call("users.endSessions", { id }); showToast("info", words.sessionsEnded(username)); } },
    reset: { title: words.resetTitle(username), text: words.resetText, action: words.makeCode, run: async () => onCode({ ...(await call("users.resetCode", { id })), title: words.resetCodeTitle(username), help: words.resetCodeHelp }) },
    factor: { title: words.factorTitle(username), text: words.factorText, action: words.removeFactor, run: async () => { await call("users.removeSecondFactor", { id }); showToast("info", words.factorRemoved(username)); } },
  };
  const shown = asking && asking !== "delete" ? confirm[asking] : null;
  return (
    <li className="row-card">
      <div className="row-main">
        <p className="download-name">{username} {isMe && <Badge tone="accent">{words.you}</Badge>} {disabled && <Badge tone="danger">{words.disabled}</Badge>}</p>
        <p className="facts"><span>{words.roles[role]}</span><span>{secondFactor ? words.secondOn : words.secondOff}</span><span>{words.sessionCount(sessions)}</span><span>{words.storage(formatBytes(storageBytes))}</span></p>
      </div>
      <Popover menu label={words.more(username)} button={{ look: "quiet", icon: "more", small: true, needsServer: true, "aria-label": words.more(username) }}>
        {(close) => {
          const ask = (what: NonNullable<typeof asking>) => () => { close(); setAsking(what); };
          return (
            <>
              <MenuItem onSelect={ask("role")}>{words.makeRole(words.roles[other])}</MenuItem>
              <MenuItem onSelect={ask("reset")}>{words.resetCode}</MenuItem>
              {!isMe && secondFactor && <MenuItem onSelect={ask("factor")}>{words.removeFactor}</MenuItem>}
              <MenuItem onSelect={ask("sessions")}>{words.endSessions}</MenuItem>
              {!isMe && <MenuItem onSelect={ask("disable")}>{disabled ? words.enable : words.disable}</MenuItem>}
              {!isMe && <MenuItem danger onSelect={ask("delete")}>{words.delete}</MenuItem>}
            </>
          );
        }}
      </Popover>
      {shown && <ConfirmDialog danger={asking === "disable" && !disabled} title={shown.title} text={shown.text} action={shown.action} onClose={() => setAsking(null)} onConfirm={() => void run(shown.run)} />}
      {asking === "delete" && <DeleteUserDialog username={username} onClose={() => setAsking(null)} onDelete={(typed) => run(() => call("users.delete", { id, username: typed }))} />}
    </li>
  );
}
