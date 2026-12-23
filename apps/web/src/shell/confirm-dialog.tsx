import { useState } from "react";
import { asking, closePassword, submitPassword } from "../state/confirm.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";

/** The one place a password is asked for again. It stays open while the answer is tried, so a mistake can be corrected. */
export function PasswordDialog() {
  const { current } = useStore(asking);
  return current && <PasswordForm problem={current.problem} needsCode={current.needsCode} busy={current.busy} />;
}

function PasswordForm({ problem, needsCode, busy }: { problem: string | null; needsCode: boolean; busy: boolean }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const missing = password === "" || (needsCode && code.trim() === "");
  return (
    <Dialog title={strings.confirm.title} onClose={closePassword} unsaved={false}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!missing && !busy) submitPassword(needsCode ? { password, secondFactor: code.replace(/\s/g, "") } : { password });
        }}
      >
        <p>{strings.confirm.intro}</p>
        <TextField label={strings.signIn.password} type="password" value={password} onChange={setPassword} autoComplete="current-password" autoFocus />
        {needsCode && <TextField label={strings.confirm.codeLabel} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" />}
        <p role="alert" className="problem">{problem}</p>
        <div className="dialog-actions">
          <Button onClick={closePassword}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={busy ? strings.confirm.checking : missing ? strings.passwords.required : null}>{busy ? strings.confirm.checking : strings.confirm.submit}</Button>
        </div>
      </form>
    </Dialog>
  );
}
