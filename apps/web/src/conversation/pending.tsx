import type { CommandStatus, Params, PendingRequest } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { placeWords } from "../agent/modes.tsx";
import { isWebAddress } from "../connectors/form.ts";
import { readEntered, startValues } from "../connectors/request-form.ts";
import { FullAddress } from "../connectors/sign-in-dialog.tsx";
import { openInBrowser, useHostBlock } from "../host.ts";
import { announce } from "../state/announcer.ts";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { SelectField, Switch, TextField } from "../ui/field.tsx";
import { DiffView } from "../ui/diff-view.tsx";
import { Icon } from "../ui/icons.tsx";
import { Badge, ActionButton } from "../ui/parts.tsx";
import { ChangeCard } from "./change-card.tsx";
import { AskingThere, askingLine } from "./device-card.tsx";

const words = strings.pending;
const place = strings.commands;
type Answer = Params<"conversations.answer">["answer"];

/** Questions and permission requests. They wait above the composer, are announced, and never take the focus. */
export function PendingCards({ pending, commands }: { pending: PendingRequest[]; /** Where commands run here. */ commands: CommandStatus | undefined }) {
  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const request of pending) {
      if (announced.current.has(request.id)) continue;
      announced.current.add(request.id);
      announce(announcement(request));
    }
  }, [pending]);
  if (pending.length === 0) return null;
  return (
    <section className="pending" aria-label={words.region}>
      {pending.map((request) => <Card key={request.id} request={request} commands={commands} />)}
    </section>
  );
}

function announcement(request: PendingRequest): string {
  const text = asked(request);
  return request.helper ? `${asker(request.helper)}. ${text}` : text;
}

function asked(request: PendingRequest): string {
  switch (request.kind) {
    case "question": return words.announceQuestion(request.question);
    case "permission": return words.announcePermission(request.title);
    case "form": return `${words.form(request.connector)}: ${request.message}`;
    case "link": return `${words.link(request.connector)}: ${request.message}`;
    case "change": return strings.change.announce(request.title);
    case "device": return request.asking ? askingLine(request, request.asking) : `${place.waits}. ${advice(request)}`;
  }
}

const asker = ({ id, kind }: { id: string; kind: string }): string => words.helper(id, strings.tools.helpers[kind] ?? kind);
/** Several helpers can ask at once, so a card and its buttons say for whom they are, also to a screen reader. */
const named = ({ helper }: PendingRequest, text: string): string => (helper ? `${text}. ${asker(helper)}` : text);
const Asker = ({ request: { helper } }: { request: PendingRequest }) => helper && <p className="help">{asker(helper)}</p>;

function Card({ request, commands }: { request: PendingRequest; commands: CommandStatus | undefined }) {
  switch (request.kind) {
    case "question": return <Question request={request} />;
    case "permission": return <Permission request={request} commands={request.tool === "run" ? commands : undefined} />;
    case "form": return <ConnectorForm request={request} />;
    case "link": return <ConnectorLink request={request} />;
    case "change": return <ChangeCard request={request} asker={request.helper && asker(request.helper)} />;
    case "device": return request.asking ? <AskingThere request={request} asking={request.asking} asker={request.helper && asker(request.helper)} reply={(answer) => reply(request, answer)} /> : <WaitingForComputer request={request} />;
  }
}

const reply = (request: PendingRequest, answer: Answer): Promise<unknown> =>
  attempt(async () => {
    await call("conversations.answer", { id: request.conversationId, requestId: request.id, answer });
    // The card goes away with its buttons, so the focus moves to the message box instead of being lost.
    document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus({ preventScroll: true });
  });

function Question({ request }: { request: Extract<PendingRequest, { kind: "question" }> }) {
  const [text, setText] = useState("");
  return (
    <div className="card" role="group" aria-label={words.question}>
      <p className="card-kicker">{words.question}</p>
      <p className="card-title">{request.question}</p>
      {request.options.length > 0 && (
        <div className="card-actions">{request.options.map((option) => <ActionButton key={option} small action={() => reply(request, { kind: "question", text: option })}>{option}</ActionButton>)}</div>
      )}
      <form className="card-form" onSubmit={(event) => { event.preventDefault(); if (text.trim()) void reply(request, { kind: "question", text: text.trim() }); }}>
        <TextField label={words.answer} value={text} onChange={setText} maxLength={20_000} />
        <ActionButton look="primary" blocked={text.trim() ? null : strings.chat.empty} action={() => reply(request, { kind: "question", text: text.trim() })}>{words.sendAnswer}</ActionButton>
      </form>
    </div>
  );
}

function Permission({ request, commands }: { request: Extract<PendingRequest, { kind: "permission" }>; commands: CommandStatus | undefined }) {
  const where = placeWords(commands);
  const [feedback, setFeedback] = useState("");
  const [ticked, setTicked] = useState(false);
  const { title, subject, subjectKind, reason, rule, destructive, remember } = request;
  const deny: Answer = feedback.trim() ? { kind: "permission", allow: false, feedback: feedback.trim() } : { kind: "permission", allow: false };
  return (
    <div className={destructive ? "card card-danger" : "card"} role="group" aria-label={named(request, words.permission)}>
      <p className="card-kicker">{words.permission} {destructive && <Badge tone="danger">{words.destructive}</Badge>}</p>
      <Asker request={request} />
      <p className="card-title">{title}</p>
      <p className="card-label">{words.subjects[subjectKind]}</p>
      {subjectKind === "diff" ? <DiffView diff={subject} label={title} /> : <pre className="subject" tabIndex={0}><code>{subject}</code></pre>}
      <p><span className="card-label">{words.reason}:</span> {reason || words.noReason}</p>
      {where && <p className="help" dir="auto">{where.line}</p>}
      <TextField label={words.feedback} value={feedback} onChange={setFeedback} maxLength={5000} />
      {remember && <label className="radio"><input type="checkbox" checked={ticked} onChange={(event) => setTicked(event.target.checked)} />{remember}</label>}
      <div className="card-actions">
        <ActionButton look="primary" aria-label={named(request, rule === null ? words.allow : words.allowOnce)} action={() => reply(request, { kind: "permission", allow: true, ...(remember && ticked ? { remember: true } : {}) })}>{rule === null ? words.allow : words.allowOnce}</ActionButton>
        {rule !== null && <ActionButton aria-label={named(request, words.always(rule))} action={() => reply(request, { kind: "permission", allow: true, always: true })}>{words.always(rule)}</ActionButton>}
        <ActionButton aria-label={named(request, words.deny)} action={() => reply(request, deny)}>{words.deny}</ActionButton>
      </div>
      {rule !== null && <p className="help">{words.alwaysHelp}</p>}
    </div>
  );
}

type Waiting = Extract<PendingRequest, { kind: "device" }>;
const advice = ({ device: { name }, here }: Waiting): string => `${place.waitsLine(name)} ${here ? place.startOrHere[here](name) : place.start(name)}`;
/** A command that goes on by itself once its computer is back. Moving the commands to this server is the person's choice alone. */
function WaitingForComputer({ request }: { request: Waiting }) {
  const { device, here, command } = request;
  return (
    <div className="card" role="group" aria-label={named(request, place.waits)}>
      <p className="card-kicker">{place.waits}</p>
      <Asker request={request} />
      <p className="card-title" dir="auto">{advice(request)}</p>
      <p className="card-label">{words.subjects.command}</p>
      <pre className="subject" tabIndex={0}><code>{command}</code></pre>
      {here && <p className="help" dir="auto">{place.runHereHelp(device.name)}</p>}
      <div className="card-actions">
        {here && <ActionButton aria-label={named(request, place.runHere)} action={() => reply(request, { kind: "device", here: true })}>{place.runHere}</ActionButton>}
        <ActionButton aria-label={named(request, place.skip)} action={() => reply(request, { kind: "device", here: false })}>{place.skip}</ActionButton>
      </div>
    </div>
  );
}

/** Values a connector asks for. It says who is asking, because the words in the card are the connector's own. */
function ConnectorForm({ request }: { request: Extract<PendingRequest, { kind: "form" }> }) {
  const { connector, message, fields } = request;
  const [entered, setEntered] = useState(() => startValues(fields));
  const [problems, setProblems] = useState<Record<string, "required" | "number">>({});
  const send = async (): Promise<void> => {
    const result = readEntered(fields, entered);
    setProblems(result.problems);
    if (Object.keys(result.problems).length === 0) await reply(request, { kind: "form", accept: true, values: result.values });
  };
  return (
    <div className="card" role="group" aria-label={named(request, words.form(connector))}>
      <p className="card-kicker"><Icon name="connector" size={16} />{words.form(connector)}</p>
      <Asker request={request} />
      <p className="card-title">{message}</p>
      <form className="connector-form" onSubmit={(event) => { event.preventDefault(); void send(); }} noValidate>
        {fields.map((field) => {
          const value = entered[field.name] ?? "";
          const set = (next: string): void => setEntered((all) => ({ ...all, [field.name]: next }));
          const problem = problems[field.name] === "required" ? strings.passwords.required : problems[field.name] === "number" ? words.notNumber : null;
          const label = field.required && field.type !== "boolean" ? `${field.label} (${strings.connectors.required})` : field.label;
          const common = { label, help: field.help || undefined, problem };
          if (field.type === "boolean") return <Switch key={field.name} label={label} help={field.help || undefined} checked={value === "true"} onChange={(on) => set(String(on))} />;
          if (field.type === "choice") return <SelectField key={field.name} {...common} value={value} onChange={set}><option value="">{words.choose}</option>{field.options.map((option) => <option key={option} value={option}>{option}</option>)}</SelectField>;
          return <TextField key={field.name} {...common} value={value} onChange={set} inputMode={field.type === "number" ? "decimal" : undefined} maxLength={20_000} autoComplete="off" />;
        })}
        <p className="help">{words.formWarning}</p>
        <div className="card-actions">
          <Button type="submit" look="primary" needsServer aria-label={named(request, words.sendForm)}>{words.sendForm}</Button>
          <ActionButton aria-label={named(request, words.decline)} action={() => reply(request, { kind: "form", accept: false })}>{words.decline}</ActionButton>
        </div>
      </form>
    </div>
  );
}

/** A connector wants a page opened. The whole address is shown first, and only web pages can be opened. */
function ConnectorLink({ request }: { request: Extract<PendingRequest, { kind: "link" }> }) {
  const { connector, message, url } = request;
  const noBrowser = useHostBlock("open-browser");
  const safe = isWebAddress(url);
  return (
    <div className="card" role="group" aria-label={named(request, words.link(connector))}>
      <p className="card-kicker"><Icon name="connector" size={16} />{words.link(connector)}</p>
      <Asker request={request} />
      <p className="card-title">{message}</p>
      <FullAddress url={url} />
      <p className="help">{safe ? words.linkHost(new URL(url).host) : strings.connectors.badAddress}</p>
      <div className="card-actions">
        <Button look="primary" icon="link" needsServer aria-label={named(request, words.openLink)} blocked={safe ? noBrowser : strings.connectors.badAddress} onClick={() => { openInBrowser(url); void reply(request, { kind: "link", accept: true }); }}>{words.openLink}</Button>
        <ActionButton aria-label={named(request, words.decline)} action={() => reply(request, { kind: "link", accept: false })}>{words.decline}</ActionButton>
      </div>
    </div>
  );
}
