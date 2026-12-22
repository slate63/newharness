import type { Result } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton, CopyButton } from "../ui/parts.tsx";

const words = strings.account;

/** Adds an authenticator app: the password, the secret to put in the app, and a code to show that it arrived. */
export function SecondFactorSetup({ onAdded, onCancel }: { onAdded: () => Promise<void>; onCancel?: () => void }) {
  const [setup, setSetup] = useState<Result<"account.startSecondFactor"> | null>(null);
  const [code, setCode] = useState("");
  const digits = code.replace(/\s/g, "");
  const begin = (): Promise<unknown> => attempt(async () => setSetup(await call("account.startSecondFactor", {})));
  const finish = (): Promise<unknown> => attempt(async () => { await call("account.finishSecondFactor", { code: digits }); await onAdded(); });
  if (!setup) {
    return (
      <div className="part-actions">
        <ActionButton look="primary" action={begin}>{words.beginSecond}</ActionButton>
        {onCancel && <Button onClick={onCancel}>{strings.cancel}</Button>}
      </div>
    );
  }
  return (
    <form className="second-factor" onSubmit={(event) => { event.preventDefault(); if (digits) void finish(); }}>
      <p>{words.secretHelp}</p>
      <Secret label={words.secret} text={setup.secret} />
      <Secret label={words.uri} text={setup.uri} />
      <TextField label={words.code} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" maxLength={10} autoFocus />
      <div className="part-actions">
        <Button type="submit" look="primary" needsServer blocked={digits ? null : strings.passwords.required}>{words.finish}</Button>
        {onCancel && <Button onClick={onCancel}>{strings.cancel}</Button>}
      </div>
    </form>
  );
}

const Secret = ({ label, text }: { label: string; text: string }) => (
  <div className="secret"><span className="card-label">{label}</span><code>{text}</code><CopyButton iconOnly small text={text} label={`${strings.copy}: ${label}`} /></div>
);
