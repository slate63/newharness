import { type Connector, type Service, serviceAddress } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { RequestError } from "../protocol-client.ts";
import { hostToAllow } from "../settings/web-form.ts";
import { Fact, Names } from "../skills/facts.tsx";
import { call, Cancelled, explain } from "../state/calls.ts";
import { change, connectors, putConnector } from "../state/connectors.ts";
import { go } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import "../styles/services.css";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatPlainDay } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { AccountPage } from "./account-page.tsx";
import { nameIsValid, nextStep, type Step } from "./form.ts";
import { contacted, freeName } from "./service.ts";
import { Choice, Steps, takenNames, Tick, useAdministratorLists } from "./service-parts.tsx";
import { StepDialog } from "./step-dialogs.tsx";

const words = strings.services;
/** `address` is the one a refusal was about. */
type Problem = { text: string; refused: string | null };

type PageProps = { service: Service; onBack?: () => void; backLabel?: string | undefined; onClose: () => void; onSaved: (connector: Connector) => void };

/** One service of the list: what it can do and whom it contacts, before anybody is contacted. `onBack` leads to the list. */
export const ServicePage = (props: PageProps) => (props.service.kind === "account" ? <AccountPage {...props} /> : <RemotePage {...props} />);

function RemotePage({ service, onBack, backLabel = words.all, onClose, onSaved }: PageProps) {
  const { name: title, summary, asksAddress, shareable, ways, access, reads, changes, sees, checked, quiet, blocked } = service;
  const administrator = useIsAdministrator();
  const lists = useAdministratorLists(administrator);
  const [name, setName] = useState(() => freeName(title, takenNames()));
  const [wayName, setWayName] = useState(ways[0]?.way);
  const [accessId, setAccessId] = useState(access[0]?.id ?? "read");
  const [shared, setShared] = useState(false);
  const [address, setAddress] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [readWithoutAsking, setReadWithoutAsking] = useState(false);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [offerToMembers, setOfferToMembers] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  // The page is long, and a problem must not stand below what can be seen.
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problem) alert.current?.scrollIntoView({ block: "nearest" }); }, [problem]);

  const way = ways.find((each) => each.way === wayName);
  const wanted = way?.wanted ?? [];
  const hosts = contacted(service, address);
  const url = asksAddress && address.trim() ? serviceAddress(service.address, address) : undefined;
  const badAddress = address.trim() !== "" && asksAddress && !url;
  const needsHttps = way?.way === "own-address" && url !== undefined && url.protocol !== "https:";
  // This only asks in time. The server decides, and what it refuses is asked for as well.
  const isPrivate = administrator && url !== undefined && (hostToAllow(url.href, lists?.allowedPrivate ?? []) !== null || problem?.refused === address);
  const badName = name.trim() !== "" && !nameIsValid(name.trim());
  const missing = wanted.find((each) => each.required && !(values[each.name] ?? each.initial).trim());
  const mayOffer = administrator && hosts !== null && lists !== null && hosts.some((host) => !lists.hostList.includes(host));
  const reason = busy ? words.connecting : blocked
    || (asksAddress && !address.trim() ? words.addressFirst : badAddress ? words.badAddress : needsHttps ? words.needsHttps(title) : "")
    || (missing ? words.missing(missing.title) : isPrivate && !allowPrivate ? words.tickFirst : !name.trim() ? words.missing(strings.connectors.name) : badName ? strings.connectors.nameProblem : "") || null;

  const connect = async (): Promise<void> => {
    if (!way) return;
    setBusy(true);
    setProblem(null);
    try {
      const { connector } = await call("connectors.addService", {
        serviceId: service.id, name: name.trim(), scope: shared ? "shared" : "personal", way: way.way, access: accessId, ...(asksAddress && { address: address.trim() }),
        values: Object.fromEntries(wanted.flatMap((each) => (values[each.name] ? [[each.name, values[each.name] ?? ""]] : []))),
        readWithoutAsking: quiet === true && readWithoutAsking, ...(isPrivate && allowPrivate && { allowPrivate }), ...(mayOffer && offerToMembers && { offerToMembers }),
      });
      if (!connector) return;
      putConnector(connector);
      onSaved(connector);
    } catch (error) {
      if (error instanceof Cancelled) return;
      const code = error instanceof RequestError ? error.code : "";
      const free = code === "conflict" ? freeName(name.trim(), [...takenNames(), name.trim()]) : null;
      setProblem({ text: free === null ? explain(error) : `${explain(error)} ${words.nameChanged(free)}`, refused: code === "refused" ? address : null });
      if (free !== null) setName(free);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="service-page" onSubmit={(event) => { event.preventDefault(); if (!reason) void connect(); }}>
      {onBack && <div><Button look="quiet" small icon="chevronLeft" onClick={onBack}>{backLabel}</Button></div>}
      <div className="service-title">
        <h3 ref={heading} tabIndex={-1}>{title}</h3>
        <span className="help">{checked === "" ? words.untried : words.checked(formatPlainDay(checked))}</span>
      </div>
      <p>{summary}</p>
      {checked === "" && <Notice>{words.untriedHelp}</Notice>}
      {blocked && <Notice tone="warn" icon="lock">{blocked}</Notice>}
      <dl className="facts-list">
        <Fact name={words.canRead}>{reads.join(", ") || words.nothing}</Fact>
        <Fact name={words.canChange}>{changes.join(", ") || words.nothing}</Fact>
        <Fact name={words.contacts}>{hosts ? <Names list={hosts} /> : words.yourAddress}<p className="help">{words.notYet}</p></Fact>
        <Fact name={words.whoSees}>{sees}</Fact>
      </dl>
      <Choice label={words.how} value={wayName} options={ways.map((each) => ({ id: each.way, title: words.ways[each.way] }))} onChange={setWayName} />
      {asksAddress && (
        <TextField
          label={words.addressOf(title)} className="mono" help={words.addressHelp(new URL(service.address.replace("{host}", "usual.invalid")).port)} placeholder={words.addressExample} maxLength={2000} inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
          // A tick was for the address it was given for.
          value={address} onChange={(next) => { setAddress(next); setAllowPrivate(false); }} problem={badAddress ? words.badAddress : needsHttps ? words.needsHttps(title) : null}
        />
      )}
      {isPrivate && <Tick label={words.allowPrivate} help={words.allowPrivateHelp(url.host)} checked={allowPrivate} onChange={setAllowPrivate} />}
      {way && way.steps.length > 0 && <Steps steps={way.steps} />}
      {wanted.map((each) => (
        <TextField
          key={`${wayName} ${each.name}`} label={each.title} help={each.help || (each.secret ? strings.connectors.secretHelp : undefined)} type={each.secret ? "password" : "text"} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={20_000}
          value={values[each.name] ?? each.initial} onChange={(value) => setValues((all) => ({ ...all, [each.name]: value }))}
        />
      ))}
      <Choice label={words.access} value={accessId} options={access} onChange={setAccessId} />
      {quiet ? <Tick label={words.readWithoutAsking} help={words.readWithoutAskingHelp} checked={readWithoutAsking} onChange={setReadWithoutAsking} /> : <p className="help">{words.asksFirst}</p>}
      <TextField label={strings.connectors.name} value={name} onChange={setName} maxLength={60} problem={badName ? strings.connectors.nameProblem : null} />
      {administrator && (
        <Choice
          label={strings.connectors.scope} value={shared ? "shared" : "personal"} onChange={(scope) => setShared(scope === "shared")}
          options={[{ id: "personal", title: strings.connectors.scopePersonal }, ...(shareable ? [{ id: "shared", title: words.everyone }] : [])]}
          help={!shareable ? words.onlyYourself : !shared || way?.way === "none" ? "" : wanted.some((each) => each.name === "key") ? words.everyoneKey : words.everyoneSignsIn}
        />
      )}
      {mayOffer && <Tick label={words.offer} help={`${words.offerHelp(hosts.join(", "))}${shared ? ` ${words.offerNeeded}` : ""}`} checked={offerToMembers} onChange={setOfferToMembers} />}
      {problem && <div role="alert" ref={alert}><Notice tone="error">{problem.text}</Notice></div>}
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button type="submit" look="primary" needsServer blocked={reason} aria-busy={busy || undefined}>{busy ? words.connecting : words.connect}</Button>
      </div>
    </form>
  );
}

/** What follows once a service is saved: it is reached, and what it still needs from the person opens here, first of all the sign-in. */
export function ServiceStart({ id, service, onClose }: { id: string; service: Service; onClose: () => void }) {
  const connector = useStore(connectors, (state) => state.list?.find((each) => each.id === id));
  // Stays until its dialog is closed, because the state changes while a sign-in ends.
  const [open, setOpen] = useState<Step | null>(null);
  const next = connector ? nextStep(connector) : null;
  if (open === null && next !== null && next !== "enable" && next !== "restart") setOpen(next);
  const isReady = open === null && connector?.state === "ready";
  const isGone = !connector || next === "enable";
  const name = connector?.name ?? "";
  const ended = useRef(false);
  useEffect(() => {
    if (ended.current || !(isReady || isGone)) return;
    ended.current = true;
    if (isReady) showToast("info", words.connected(name));
    onClose();
  }, [isReady, isGone, name, onClose]);

  if (!connector) return null;
  const closeStep = (): void => {
    const now = connectors.get().list?.find((each) => each.id === id);
    if (now && nextStep(now) !== open) setOpen(null);
    else onClose();
  };
  if (open) return <StepDialog step={open} connector={connector} onClose={closeStep} />;
  if (next !== "restart") {
    return (
      <Dialog title={words.connectingTo(name)} onClose={onClose}>
        <Loading label={words.connecting} />
        <p className="help">{words.goesOn}</p>
        <div className="dialog-actions"><Button onClick={onClose}>{strings.close}</Button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title={words.failed(name)} onClose={onClose}>
      <div role="alert"><Notice tone="error">{connector.problem || strings.connectors.states.failed}</Notice></div>
      <p>{service.asksAddress ? words.failedAtHome : words.mayHaveChanged}</p>
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.close}</Button>
        <ActionButton action={() => change(call("connectors.restart", { id }))}>{strings.retry}</ActionButton>
        <Button look="primary" onClick={() => { onClose(); go({ screen: "connectors", id }); }}>{words.openItsPage}</Button>
      </div>
    </Dialog>
  );
}
