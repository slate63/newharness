import type { AddressStatus } from "@newharness/protocol";
import { useState } from "react";
import { changeAddress } from "../state/address.ts";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextArea } from "../ui/field.tsx";
import { CopyButton, Notice } from "../ui/parts.tsx";
import { QrCode } from "./qr.tsx";
import type { FormProps } from "./ways.tsx";

const words = strings.address.own;
const most = 5;

/** The name or address the browser uses now, as a start. The machine itself has one that no other device can use. */
function nameHere(url: string): string {
  const name = new URL(url).hostname.replace(/^\[|\]$/g, "");
  return /^(localhost|.+\.localhost|127\..+|::1)$/.test(name) ? "" : name;
}

/** The names an authority of one's own shall vouch for. The server makes all the rest. */
export function OwnForm({ here, onBack, onProposed }: FormProps) {
  const [text, setText] = useState(() => nameHere(here.url));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const names = text.split(/[\s,]+/).filter(Boolean);
  const blocked = busy ? words.making : names.length === 0 ? words.missing : names.length > most ? words.tooMany : null;
  const propose = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      await changeAddress(() => call("address.propose", { way: "own", names }));
      onProposed();
    }, setProblem);
    setBusy(false);
  };
  return (
    <form className="address-form" onSubmit={(event) => { event.preventDefault(); if (!blocked) void propose(); }}>
      <p>{words.lead}</p>
      <TextArea label={words.names} help={words.help} placeholder={"nas.lan\n192.168.1.20"} rows={3} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" maxLength={1500} value={text} onChange={(next) => { setText(next); setProblem(null); }} />
      <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
      <div className="part-actions">
        <Button type="submit" look="primary" needsServer blocked={blocked}>{busy ? words.making : words.make}</Button>
        <Button onClick={onBack}>{strings.back}</Button>
      </div>
    </form>
  );
}

/** The file of the authority, how to compare it, and what each kind of device needs. `folded`: for one more device later. */
export function OwnTrust({ status: { plain, fingerprint }, url, folded = false }: { status: AddressStatus; url: string; folded?: boolean }) {
  if (!fingerprint) return null;
  // The same port answers with and without encryption. A device that does not trust the authority yet gets the file more easily without.
  const { protocol, hostname, port } = new URL(url);
  const file = plain ? new URL(`http://${hostname}:${port || "443"}/certificate.crt`).href : `${protocol}//${new URL(url).host}/certificate.crt`;
  const steps = (
    <>
      <p>{words.trustLead}</p>
      <div className="address-link">
        <QrCode text={file} label={words.qr} />
        <div>
          <p><strong>{words.file}</strong></p>
          <div className="secret"><span className="card-label">{words.link}</span><code>{file}</code><CopyButton iconOnly text={file} label={words.copy} /></div>
          <div className="secret"><span className="card-label">{words.fingerprint}</span><code>{fingerprint}</code></div>
          <p>{words.compare}</p>
        </div>
      </div>
      <div className="address-devices">{words.devices.map(([name, each]) => <div key={name}><h3>{name}</h3><ol className="steps">{each.map((step) => <li key={step}>{step}</li>)}</ol></div>)}</div>
    </>
  );
  return folded ? <details className="address-trust"><summary>{words.trust}</summary>{steps}</details> : <div className="address-trust"><h3>{words.trust}</h3>{steps}</div>;
}
