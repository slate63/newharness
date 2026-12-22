import type { Params, PendingRequest } from "@newharness/protocol";
import { useState } from "react";
import { RequestError, type Confirm } from "../protocol-client.ts";
import { attempt } from "../state/calls.ts";
import { serverInfo } from "../state/server-info.ts";
import { client } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge, Notice } from "../ui/parts.tsx";

const words = strings.change;
type Request = Extract<PendingRequest, { kind: "change" }>;
type Answer = Params<"conversations.answer">["answer"];

/**
 * The assistant wants to change something in this app. The card lists exactly what will change.
 * What is typed here goes to the server with the answer and into nothing else, so the password is asked for on the card itself.
 */
export function ChangeCard({ request, asker }: { request: Request; asker?: string | undefined }) {
  const { title, lines, secrets, note, needsPassword, destructive, everyone, tainted } = request;
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<{ field: "password" | "code"; text: string } | null>(null);
  const [asksCode, setAsksCode] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const hasFactor = useStore(serverInfo, ({ info }) => info?.user.secondFactor === true);
  const needsCode = needsPassword && (hasFactor || asksCode);
  const empty = (text: string | undefined): string | null => (tried && !text?.trim() ? strings.passwords.required : null);

  const send = (answer: Answer, confirm?: Confirm): Promise<unknown> => attempt(async () => {
    try {
      await client.request("conversations.answer", { id: request.conversationId, requestId: request.id, answer }, confirm);
    } catch (error) {
      if (!(error instanceof RequestError) || !["wrong-password", "second-factor-required", "password-required"].includes(error.code)) throw error;
      if (error.code === "second-factor-required") setAsksCode(true);
      setProblem({ field: error.code === "second-factor-required" ? "code" : "password", text: error.message });
      return;
    }
    // The card goes away with its buttons, so the focus moves to the message box instead of being lost.
    document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus({ preventScroll: true });
  });
  const allow = async (): Promise<void> => {
    setTried(true);
    setProblem(null);
    if (busy || secrets.some(({ name, required }) => required && !typed[name]?.trim()) || (needsPassword && !password) || (needsCode && !code.trim())) return;
    setBusy(true);
    const values = Object.fromEntries(Object.entries(typed).filter(([, value]) => value !== ""));
    await send({ kind: "change", allow: true, values }, needsPassword ? { password, ...(needsCode ? { secondFactor: code.replace(/\s/g, "") } : {}) } : undefined);
    setBusy(false);
  };

  return (
    <form className={destructive ? "card card-danger" : "card"} role="group" aria-label={words.region} noValidate onSubmit={(event) => { event.preventDefault(); void allow(); }}>
      <p className="card-kicker"><Icon name="settings" size={16} />{words.region} {destructive && <Badge tone="danger">{words.removes}</Badge>}{everyone && <Badge tone="warn">{words.everyone}</Badge>}</p>
      {asker && <p className="help">{asker}</p>}
      <p className="card-title">{title}</p>
      <dl className="change-lines">
        {lines.map(({ label, from, to }, index) => (
          <div key={index} className={to === null ? "change-gone" : undefined}>
            <dt>{label}</dt>
            <dd>
              {from !== null && <Value word={to === null ? null : words.now} text={from} old />}
              {to !== null && <Value word={from === null ? null : words.next} text={to} />}
              {to === null && <span className="change-removed">{words.removed}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {note && <p className="help">{note}</p>}
      {tainted && <Notice tone="warn">{words.tainted}</Notice>}
      {secrets.map(({ name, label, help, required }) => (
        <TextField
          key={name} type="password" autoComplete="off" maxLength={20_000} label={required ? label : words.optional(label)} help={`${help} ${words.secretHelp}`.trim()} problem={required ? empty(typed[name]) : null}
          value={typed[name] ?? ""} onChange={(value) => setTyped((all) => ({ ...all, [name]: value }))}
        />
      ))}
      {needsPassword && <TextField type="password" autoComplete="current-password" label={words.password} value={password} onChange={setPassword} problem={problem?.field === "password" ? problem.text : empty(password)} />}
      {needsCode && <TextField label={strings.confirm.codeLabel} value={code} onChange={setCode} inputMode="numeric" autoComplete="one-time-code" problem={problem?.field === "code" ? problem.text : empty(code)} />}
      <div className="card-actions">
        <Button type="submit" look={destructive ? "danger" : "primary"} needsServer blocked={busy ? words.working : null}>{busy ? words.working : words.allow}</Button>
        <ActionButton action={() => send({ kind: "change", allow: false })}>{words.deny}</ActionButton>
      </div>
    </form>
  );
}

/** One value, whole. Long ones scroll in a box of their own. */
function Value({ word, text, old = false }: { word: string | null; text: string; old?: boolean }) {
  const long = text.length > 160 || text.includes("\n");
  return (
    <div className={old ? "change-value change-old" : "change-value"}>
      {word && <span className="change-word">{word}</span>}
      {long ? <pre className="subject" tabIndex={0}><code>{text}</code></pre> : <span className="change-text">{text}</span>}
    </div>
  );
}
