import type { AddressCheck, AddressStatus } from "@newharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { lacksCertificate } from "../host.ts";
import { Part } from "../settings/part.tsx";
import { addressStatus, changeAddress, loadAddress } from "../state/address.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { formatDay, formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { homeAt } from "./home.ts";
import { OwnTrust } from "./own-authority.tsx";
import { QrCode } from "./qr.tsx";
import { Ways } from "./ways.tsx";
import "../styles/web.css";
import "../styles/address.css";

const words = strings.address;
type Current = NonNullable<AddressStatus["current"]>;
type Proposed = NonNullable<AddressStatus["proposed"]>;

/** For administrators: what the address of this server lets a browser do, and how to get one with https. Every change asks for the password. */
export function AddressScreen() {
  const status = useStore(addressStatus);
  const [problem, setProblem] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const load = useCallback((): void => void loadAddress().then(() => setProblem(null), (error: unknown) => setProblem(explain(error))), []);
  useEffect(load, [load]);
  if (!status) return problem ? <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{problem}</Notice> : <Loading />;
  // The button that was pressed goes away with what it was for.
  const moved = (): void => area.current?.focus();
  const { here, current, proposed, fixedByEnvironment } = status;
  return (
    <>
      <Works here={here} />
      <div ref={area} className="address-area" tabIndex={-1}>
        {fixedByEnvironment ? <Notice>{words.fixed}</Notice> : (
          <>
            {current && <InUse status={status} current={current} onRemoved={moved} />}
            {proposed ? <Check key={proposed.url} status={status} proposed={proposed} onDone={moved} /> : <Ways status={status} onProposed={moved} />}
          </>
        )}
      </div>
    </>
  );
}

function Works({ here }: { here: AddressStatus["here"] }) {
  const { title, always, needs, safe, machine } = words.works;
  if (here.secure) return <Part title={title(here.url)}><p>{safe}</p></Part>;
  return (
    <Part title={title(here.url)}>
      {!lacksCertificate() && <p>{machine}</p>}
      <dl className="facts-list">{[always, needs].map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>
    </Part>
  );
}

function InUse({ status, current: { url, way, until, renewsAt, home, problem }, onRemoved }: { status: AddressStatus; current: Current; onRemoved: () => void }) {
  const { here, plain, proposed } = status;
  const [asking, setAsking] = useState(false);
  const isHere = here.url === url;
  const facts = [[words.current.way, words.current.ways[way]], ...(until ? [[words.current.until, formatDay(until)]] : []), ...(renewsAt ? [[words.name.renews, formatDay(renewsAt)]] : []), ...(home ? [[words.current.home, home]] : [])];
  // It can be switched on again from anywhere. Switched off here by mistake, it would shut out whoever does it.
  const plainBlock = way === "front" ? words.current.plainFront : plain && !isHere ? words.current.plainFirst(url) : null;
  // Somebody at another private address than the name leads to: the server got a new one, or has two.
  const at = homeAt(here.url), moved = way === "name" && at !== null && home !== null && at !== home ? at : null;
  const move = (): Promise<unknown> => attempt(() => changeAddress(() => call("address.setHome", { home: moved ?? "" })));
  const renew = (): Promise<unknown> => attempt(() => changeAddress(() => call("address.renew", {})));
  const remove = (): void => { setAsking(false); void attempt(async () => { await changeAddress(() => call("address.remove", {})); onRemoved(); }); };
  return (
    <Part title={words.current.title} action={<Button small needsServer blocked={proposed ? words.current.removeFirst : null} onClick={() => setAsking(true)}>{strings.remove}</Button>}>
      <p className="download-name"><a href={url}>{url}</a></p>
      {!isHere && <p>{words.current.elsewhere(here.url)}</p>}
      {moved && <Notice action={<ActionButton small busyLabel={words.name.moving} action={move}>{words.name.move}</ActionButton>}>{words.name.moved(moved)}</Notice>}
      {problem && <Notice tone="warn">{problem}</Notice>}
      <dl className="facts-list">{facts.map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>
      {way === "name" && <div className="part-actions"><ActionButton busyLabel={words.name.renewing} action={renew}>{words.name.renew}</ActionButton></div>}
      <Switch label={words.current.plain} help={plainBlock ?? words.current.plainHelp} blocked={plainBlock} checked={plain} onChange={(allowed) => attempt(() => changeAddress(() => call("address.setPlain", { allowed })))} />
      {/* The file is that of the address being tried, as long as there is one of the same way. */}
      {way === "own" && proposed?.way !== "own" && <OwnTrust status={status} url={url} folded />}
      {asking && (
        <ConfirmDialog danger title={words.current.removeTitle(url)} text={way === "name" ? `${words.current.removeText} ${words.name.removeText}` : words.current.removeText} action={strings.remove} onClose={() => setAsking(false)} onConfirm={remove}>
          {isHere && <Notice tone="warn">{words.current.removeHere(url)}</Notice>}
        </ConfirmDialog>
      )}
    </Part>
  );
}

/** An address that is being tried: a link for the phone, what the phone found, and taking it into use. */
function Check({ status, proposed: { url, way, step, problem, checks, proxy }, onDone }: { status: AddressStatus; proposed: Proposed; onDone: () => void }) {
  const [link, setLink] = useState<{ link: string; expiresAt: string } | null>(null);
  const [trust, setTrust] = useState(false);
  // The server looks the name up by itself. All else was found by the browser that opened the link, and the link ended with that.
  const tried = checks.filter(({ id }) => id !== "lookup");
  const hasPassed = tried.length > 0 && tried.every(({ ok }) => ok);
  const make = (): Promise<unknown> => attempt(async () => setLink(await call("address.startCheck", {})));
  const use = (): Promise<unknown> => attempt(async () => { await changeAddress(() => call("address.use", { trustProxy: trust && proxy !== null })); onDone(); });
  const giveUp = (): Promise<unknown> => attempt(async () => { await changeAddress(() => call("address.remove", {})); onDone(); });
  return (
    <Part title={words.check.title} help={words.check.trying(url)}>
      {problem && <Notice tone={step === "failed" ? "error" : "warn"}>{problem}</Notice>}
      {way === "name" && step !== "check" && <Progress step={step} />}
      {way === "own" && !hasPassed && <OwnTrust status={status} url={url} folded={link !== null} />}
      {step === "check" && tried.length === 0 && (link ? <PhoneLink {...link} /> : <p>{words.check.first}</p>)}
      <div className="address-found" role="status">
        {checks.length > 0 && <ul className="rows">{checks.map((check) => <Found key={check.id} check={check} />)}</ul>}
        {tried.length > 0 && (hasPassed ? <Notice icon="check"><strong>{words.check.passed}</strong> {words.check.once}</Notice> : <Notice tone="warn">{words.check.notYet}</Notice>)}
      </div>
      {hasPassed && proxy !== null && (
        <div>
          <label className="radio"><input type="checkbox" aria-describedby="address-trust" checked={trust} onChange={(event) => setTrust(event.target.checked)} /><span>{words.check.trust(proxy)}</span></label>
          <p className="help" id="address-trust">{words.check.trustHelp(proxy)}</p>
        </div>
      )}
      <div className="part-actions">
        {hasPassed && <ActionButton look="primary" busyLabel={words.check.using} action={use}>{words.check.use}</ActionButton>}
        {step === "check" && <ActionButton look={hasPassed || (link && tried.length === 0) ? "plain" : "primary"} busyLabel={words.check.making} action={make}>{link || tried.length > 0 ? words.check.again : words.check.make}</ActionButton>}
        <ActionButton busyLabel={words.check.givingUp} action={giveUp}>{words.check.giveUp}</ActionButton>
      </div>
    </Part>
  );
}

const lines = ["name", "proof", "certificate"] as const;
/** What the server does by itself until a name has its certificate. */
function Progress({ step }: { step: Proposed["step"] }) {
  if (step === "failed") return <p>{words.name.failed}</p>;
  const at = lines.findIndex((line) => line === step);
  return (
    <>
      <ol className="rows" role="status" aria-label={words.name.progress}>
        {lines.map((line, index) => (
          <li key={line} className="row-card">
            <div className="row-main"><p>{words.name.lines[line]}</p></div>
            <Badge tone={index < at ? "ok" : index === at ? "accent" : "plain"}>{index < at ? words.name.done : index === at ? words.name.now : words.name.later}</Badge>
          </li>
        ))}
      </ol>
      <p className="help">{words.name.takes}</p>
    </>
  );
}

function PhoneLink({ link, expiresAt }: { link: string; expiresAt: string }) {
  return (
    <div className="address-link">
      <QrCode text={link} label={words.check.qr} />
      <div>
        <p><strong>{words.check.open}</strong></p>
        <p className="help">{words.check.works(formatWhen(expiresAt))}</p>
        <div className="secret"><span className="card-label">{words.check.link}</span><code>{link}</code><CopyButton iconOnly text={link} label={words.check.copy} /></div>
      </div>
    </div>
  );
}

function Found({ check: { id, ok, problem } }: { check: AddressCheck }) {
  return (
    <li className="row-card">
      <div className="row-main"><p>{words.check.names[id]}</p>{problem && <p className="help">{problem}</p>}</div>
      <Badge tone={ok ? "ok" : ok === null || id === "lookup" ? "warn" : "danger"}>{ok ? words.check.ok : ok === null ? words.check.unknown : words.check.failed}</Badge>
    </li>
  );
}
