import type { Start } from "@newharness/protocol";
import type { MadeSecret } from "../state/starts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { CopyButton, Notice } from "../ui/parts.tsx";
import { signingSecret } from "./start-form.ts";

const words = strings.starts.secret;

/** The address and the secret of a start. The server does not tell the secret again. */
export function SecretDialog({ start: { name, when }, made: { address, secret, reach }, onClose }: { start: Start; made: MadeSecret; onClose: () => void }) {
  if (when.kind !== "address") return null;
  const { check } = when;
  const shown = check === "standard" ? signingSecret(secret) : secret;
  const line = `curl -X POST '${address}' -H 'Authorization: Bearer ${secret}' -H 'Content-Type: application/json' -d '{"title":"Hello"}'`;
  return (
    <Dialog wide title={words.title(name)} onClose={onClose}>
      <Notice tone="warn">{words.once}</Notice>
      {reach === "home" && <p>{words.home}</p>}
      <div className="secret"><span className="card-label">{words.address}</span><code>{address}</code><CopyButton iconOnly small text={address} label={words.copyAddress} data-autofocus /></div>
      <div className="secret"><span className="card-label">{check === "gitlab" ? words.token : words.secret}</span><code>{shown}</code><CopyButton iconOnly small text={shown} label={words.copySecret} /></div>
      <p>{words.steps[check]}</p>
      {check === "secret" && <div className="secret"><span className="card-label">{words.ready}</span><code>{line}</code><CopyButton iconOnly small text={line} label={words.copyLine} /></div>}
      <div className="dialog-actions"><Button look="primary" onClick={onClose}>{words.have}</Button></div>
    </Dialog>
  );
}
