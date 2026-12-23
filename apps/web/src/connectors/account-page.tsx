import type { AccountPart, AddedService, Connector, Service } from "@newharness/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { openInBrowser, useHostBlock } from "../host.ts";
import { RequestError } from "../protocol-client.ts";
import { hostToAllow } from "../settings/web-form.ts";
import { Fact, Names } from "../skills/facts.tsx";
import { call, Cancelled, explain } from "../state/calls.ts";
import { putConnector } from "../state/connectors.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { strings } from "../strings.ts";
import "../styles/services.css";
import { Button } from "../ui/button.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { formatPlainDay } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { inGroups, isPartial, missingFrom, namesServers, placesOf, signsInThere, wantedOf } from "./account.ts";
import { nameIsValid } from "./form.ts";
import { freeName } from "./service.ts";
import { Steps, takenNames, Tick, useAdministratorLists } from "./service-parts.tsx";

const words = strings.services;
const own = words.account;
/** `parts` are those that were tried when nothing was saved. */
type Problem = { text: string; parts: AccountPart[] };

/** Connects mail, calendars, contacts and files. The server tries each part, and what came of it stays here until the person closes it. */
export function AccountPage({ service, onBack, backLabel = words.all, onClose, onSaved }: { service: Service; onBack?: () => void; backLabel?: string | undefined; onClose: () => void; onSaved: (connector: Connector) => void }) {
  const { name: title, summary, asksAddress, access, reads, changes, sees, checked, blocked } = service;
  const administrator = useIsAdministrator();
  const lists = useAdministratorLists(administrator);
  const [name, setName] = useState(() => freeName(title, takenNames()));
  const [address, setAddress] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [readWithoutAsking, setReadWithoutAsking] = useState(false);
  const [offerToMembers, setOfferToMembers] = useState(false);
  // Both are for the servers they were given for, and no others.
  const [allowedFor, setAllowedFor] = useState("");
  const [refusedFor, setRefusedFor] = useState("");
  /** The sign-in at the person's own server that waits for them. */
  const [wait, setWait] = useState<{ url: string; waitId: string } | null>(null);
  const [question, setQuestion] = useState<AddedService["certificate"]>(null);
  /** Compared once already, so that a wrong password does not lead to the same question again. */
  const [agreed, setAgreed] = useState<{ servers: string; sha256: string } | null>(null);
  const [added, setAdded] = useState<{ connector: Connector; parts: AccountPart[] } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problem) alert.current?.scrollIntoView({ block: "nearest" }); }, [problem]);

  const isThere = signsInThere(service), wanted = wantedOf(service).filter((each) => each.name !== "waitId");
  const steps = service.ways[0]?.steps ?? [];
  const has = (field: string): boolean => Boolean(values[field]?.trim());
  const { hosts, open } = placesOf(service, address, values);
  const servers = hosts.join(", ");
  const closed = hosts.filter((host) => hostToAllow(host, lists?.allowedPrivate ?? []) !== null);
  // This only asks in time. The server decides, and what it refuses is asked for as well.
  const isPrivate = administrator && servers !== "" && (closed.length > 0 || refusedFor === servers);
  const allowPrivate = isPrivate && allowedFor === servers;
  const mayOffer = administrator && lists !== null && hosts.some((host) => !lists.hostList.includes(host));
  const badAddress = asksAddress && address.trim() !== "" && hosts.length === 0;
  const badName = name.trim() !== "" && !nameIsValid(name.trim());
  const reason = busy ? own.trying : blocked
    || (asksAddress && !address.trim() ? words.addressFirst : badAddress ? words.badAddress : missingFrom(service, values))
    || (isPrivate && !allowPrivate ? words.tickFirst : !name.trim() ? words.missing(strings.connectors.name) : badName ? strings.connectors.nameProblem : null);

  const attempt = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try { await work(); } catch (error) {
      if (error instanceof Cancelled) return;
      const code = error instanceof RequestError ? error.code : "", text = explain(error);
      const free = code === "conflict" ? freeName(name.trim(), [...takenNames(), name.trim()]) : null;
      if (free !== null) setName(free);
      // The server names the tick that is missing. Other refusals are about something else.
      if (code === "refused" && text.includes(words.allowPrivate)) setRefusedFor(servers);
      const isOver = code === "not-found" && wait !== null;
      if (isOver) setWait(null);
      setProblem({ text: isOver ? own.over : free === null ? text : `${text} ${words.nameChanged(free)}`, parts: [] });
    } finally { setBusy(false); }
  };
  const begin = () => attempt(async () => setWait(await call("connectors.nextcloudStart", { address: address.trim(), ...(allowPrivate && { allowPrivate }) })));
  const connect = (sha256?: string) => attempt(async () => {
    if (sha256 !== undefined) setAgreed({ servers, sha256 });
    const certificate = sha256 ?? (agreed?.servers === servers ? agreed.sha256 : undefined);
    const given = Object.fromEntries(wanted.flatMap((each) => { const value = values[each.name] ?? ""; return value.trim() ? [[each.name, value]] : []; }));
    const result = await call("connectors.addService", {
      serviceId: service.id, name: name.trim(), scope: "personal", way: "app-password", access: access[0]?.id ?? "read", ...(asksAddress && { address: address.trim() }),
      values: { ...given, ...(wait && { waitId: wait.waitId }), ...(certificate !== undefined && { certificate }) },
      readWithoutAsking, ...(allowPrivate && { allowPrivate }), ...(mayOffer && offerToMembers && { offerToMembers }),
    });
    setQuestion(result.certificate);
    if (result.connector) {
      putConnector(result.connector);
      setAdded({ connector: result.connector, parts: result.parts });
    } else if (!result.certificate) setProblem({ text: own.nothingWorked, parts: result.parts });
  });

  const told = problem && <div role="alert" ref={alert}><Notice tone="error">{problem.text}{problem.parts.length > 0 && <Parts parts={problem.parts} />}</Notice></div>;
  if (added) {
    return (
      <section className="service-page" aria-label={own.results}>
        <Heading>{own.connected(added.connector.name)}</Heading>
        <Parts parts={added.parts} />
        {isPartial(service, values, added.connector, added.parts) && <p className="help">{own.leftOut}</p>}
        <div className="dialog-actions"><Button look="primary" onClick={() => onSaved(added.connector)}>{own.done}</Button></div>
      </section>
    );
  }
  if (question) {
    return (
      <section className="service-page" aria-label={own.certificateTitle}>
        <Heading>{own.certificateTitle}</Heading>
        <p>{own.certificate(question.host)}</p>
        <div className="certificate">
          <span className="field-label">{own.sha256}</span>
          <code>{inGroups(question.sha256).map((group) => <span key={group}>{group}</span>)}</code>
          <CopyButton text={question.sha256} />
        </div>
        <p>{own.compare}</p>
        {told}
        {busy && <Loading label={own.trying} />}
        <div className="dialog-actions">
          <Button onClick={() => { setQuestion(null); setProblem(null); }} blocked={busy ? own.trying : null}>{own.back}</Button>
          <Button look="primary" needsServer blocked={busy ? own.trying : null} aria-busy={busy || undefined} onClick={() => void connect(question.sha256)}>{own.same}</Button>
        </div>
      </section>
    );
  }
  return (
    <form className="service-page" onSubmit={(event) => { event.preventDefault(); if (!reason) void (isThere && !wait ? begin() : connect()); }}>
      {onBack && <div><Button look="quiet" small icon="chevronLeft" onClick={onBack}>{backLabel}</Button></div>}
      <div className="service-title">
        <Heading>{title}</Heading>
        <span className="help">{checked === "" ? words.untried : words.checked(formatPlainDay(checked))}</span>
      </div>
      <p>{summary}</p>
      {checked === "" && <Notice>{words.untriedHelp}</Notice>}
      {blocked && <Notice tone="warn" icon="lock">{blocked}</Notice>}
      <dl className="facts-list">
        <Fact name={words.canRead}>{reads.join(", ") || words.nothing}</Fact>
        <Fact name={words.canChange}>{changes.join(", ") || words.nothing}</Fact>
        <Fact name={words.contacts}>{hosts.length > 0 ? <Names list={hosts} /> : asksAddress ? words.yourAddress : own.yourServers}{!wait && <p className="help">{isThere ? own.notYetThere : words.notYet}</p>}</Fact>
        <Fact name={words.whoSees}>{sees}</Fact>
        <Fact name={own.who}>{own.onlyYou}</Fact>
      </dl>
      {!wait && steps.length > 0 && <Steps steps={steps} />}
      {asksAddress && (
        <TextField
          label={words.addressOf(title)} className="mono" help={words.addressHelp("")} placeholder="cloud.example.com" maxLength={2000} inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
          value={address} onChange={setAddress} readOnly={wait !== null} problem={badAddress ? words.badAddress : null}
        />
      )}
      {wait && <SignInThere name={title} url={wait.url} onOther={() => { setWait(null); setProblem(null); }} />}
      {wanted.map((each) => {
        const change = (value: string): void => setValues((all) => ({ ...all, [each.name]: value }));
        const value = values[each.name] ?? each.initial;
        // These two say more about a mail server, so they wait until there is one.
        if ((each.name === "smtp_security" && !has("smtp")) || (each.name === "from" && !has("imap"))) return null;
        if (each.name === "smtp_security") return <SelectField key={each.name} label={own.security} value={value} onChange={change}><option value="">{own.byPort}</option><option value="tls">{own.tls}</option><option value="starttls">{own.starttls}</option></SelectField>;
        return <TextField key={each.name} label={each.title} help={each.help || undefined} type={each.secret ? "password" : "text"} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={20_000} value={value} onChange={change} problem={each.name === "calendar_link" && has("calendar") && has("calendar_link") && namesServers(service) ? own.notBoth : null} />;
      })}
      {isPrivate && <Tick label={words.allowPrivate} help={words.allowPrivateHelp((closed.length > 0 ? closed : hosts).join(", "))} checked={allowPrivate} onChange={(on) => setAllowedFor(on ? servers : "")} />}
      <Tick label={words.readWithoutAsking} help={changes.includes("drafts") ? own.readHelpMail : own.readHelp} checked={readWithoutAsking} onChange={setReadWithoutAsking} />
      <TextField label={strings.connectors.name} value={name} onChange={setName} maxLength={60} problem={badName ? strings.connectors.nameProblem : null} />
      {mayOffer && <Tick label={words.offer} help={words.offerHelp(servers)} checked={offerToMembers} onChange={setOfferToMembers} />}
      {told}
      {busy && <Loading label={isThere && !wait ? strings.loading : own.trying} />}
      <div className="dialog-actions dialog-actions-stay">
        {/* Here, because these buttons can be pressed without having seen the end of the page. */}
        {open.length > 0 && <div role="status" className="account-warning"><Notice tone="warn"><strong>{own.unprotected}</strong> {own.unprotectedHelp(open.join(", "))}</Notice></div>}
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button type="submit" look="primary" needsServer blocked={reason} aria-busy={busy || undefined}>{!isThere ? words.connect : wait ? own.done : own.signInThere(title)}</Button>
      </div>
    </form>
  );
}

/** Takes the focus when it appears, because what stood there before is gone. */
function Heading({ children }: { children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return <h3 ref={heading} tabIndex={-1}>{children}</h3>;
}

/** What the server says of each part, in its own whole sentences. */
const Parts = ({ parts }: { parts: AccountPart[] }) => <ul className="account-parts">{parts.map(({ part, works, text }) => <li key={part} data-works={works}><Icon name={works ? "check" : "close"} size={16} /><span>{text}</span></li>)}</ul>;

/** The page where the person agrees is one of their own server, so it is opened by them and named first. */
function SignInThere({ name, url, onOther }: { name: string; url: string; onOther: () => void }) {
  const noBrowser = useHostBlock("open-browser");
  const { host } = new URL(url);
  return (
    <section className="service-steps" aria-label={own.thereSteps(name)}>
      <h4 className="field-label">{own.thereSteps(name)}</h4>
      <ol className="sign-in-steps">
        <li><p>{own.openThere(host)}</p><Button small icon="link" blocked={noBrowser} onClick={() => openInBrowser(url)}>{words.openHost(host)}</Button></li>
        <li><p>{own.comeBack}</p></li>
      </ol>
      <div><Button look="quiet" small onClick={onOther}>{own.otherAddress}</Button></div>
    </section>
  );
}
