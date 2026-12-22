import type { Role } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { formatFull } from "../ui/format.ts";
import { ActionButton, CopyButton, Notice } from "../ui/parts.tsx";

const words = strings.users;

function RoleField({ role, onChange }: { role: Role; onChange: (role: Role) => void }) {
  return (
    <SelectField label={words.role} help={words.roleHelp[role]} value={role} onChange={(value) => onChange(value as Role)}>
      <option value="member">{words.roles.member}</option>
      <option value="administrator">{words.roles.administrator}</option>
    </SelectField>
  );
}

export function CreateUserDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [role, setRole] = useState<Role>("member");
  const badName = username !== "" && !/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u.test(username.trim());
  const blocked = !username.trim() ? strings.passwords.required : badName ? strings.passwords.usernameHelp : password.length < 10 ? strings.passwords.help : password !== again ? strings.passwords.mismatch : null;
  const create = (): Promise<unknown> =>
    attempt(async () => {
      const made = await call("users.create", { username: username.trim(), password, role });
      showToast("info", words.created(made.username));
      onCreated();
      onClose();
    });
  return (
    <Dialog title={words.create} onClose={onClose}>
      <p className="help">{words.createHelp}</p>
      <TextField label={strings.signIn.username} value={username} onChange={setUsername} help={strings.passwords.usernameHelp} problem={badName ? strings.passwords.usernameHelp : null} autoComplete="off" spellCheck={false} autoCapitalize="none" autoFocus />
      <TextField label={strings.signIn.password} type="password" value={password} onChange={setPassword} help={strings.passwords.help} autoComplete="new-password" maxLength={200} />
      <TextField label={strings.passwords.again} type="password" value={again} onChange={setAgain} autoComplete="new-password" maxLength={200} problem={again && again !== password ? strings.passwords.mismatch : null} />
      <RoleField role={role} onChange={setRole} />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" blocked={blocked} action={create}>{words.create}</ActionButton>
      </div>
    </Dialog>
  );
}

export type OneTimeCode = { code: string; expiresAt: string; title: string; help: string };

export function InviteDialog({ onClose, onCode }: { onClose: () => void; onCode: (code: OneTimeCode) => void }) {
  const [role, setRole] = useState<Role>("member");
  return (
    <Dialog title={words.invite} onClose={onClose}>
      <p className="help">{words.inviteHelp}</p>
      <RoleField role={role} onChange={setRole} />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" action={() => attempt(async () => onCode({ ...(await call("users.invite", { role })), title: words.inviteCodeTitle, help: words.inviteCodeHelp }))}>{words.makeCode}</ActionButton>
      </div>
    </Dialog>
  );
}

/** A code the server keeps only as a hash, so this is the one time it can be read. */
export function CodeDialog({ code: { code, expiresAt, title, help }, onClose }: { code: OneTimeCode; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{help}</p>
      <div className="secret"><span className="card-label">{words.code}</span><code className="one-time">{code}</code><CopyButton iconOnly small text={code} label={words.copyCode} /></div>
      <Notice tone="warn">{words.shownOnce} {words.expires(formatFull(expiresAt))}.</Notice>
      <div className="dialog-actions"><Button look="primary" onClick={onClose}>{words.haveIt}</Button></div>
    </Dialog>
  );
}

export function DeleteUserDialog({ username, onClose, onDelete }: { username: string; onClose: () => void; onDelete: (typed: string) => Promise<void> }) {
  const [typed, setTyped] = useState("");
  return (
    <Dialog title={words.deleteTitle(username)} onClose={onClose}>
      <p>{words.deleteText}</p>
      <TextField label={words.typeName(username)} value={typed} onChange={setTyped} autoComplete="off" spellCheck={false} autoCapitalize="none" />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="danger" blocked={typed === username ? null : words.notTyped} action={() => onDelete(typed)}>{words.delete}</ActionButton>
      </div>
    </Dialog>
  );
}
