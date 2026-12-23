import type { AddressStatus, AddressWay, NameService } from "@newharness/protocol";
import { useId, useState, type ReactNode } from "react";
import { Part } from "../settings/part.tsx";
import { changeAddress } from "../state/address.ts";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { Badge, CopyButton, Notice } from "../ui/parts.tsx";
import { homeAt } from "./home.ts";
import { OwnForm } from "./own-authority.tsx";

const words = strings.address.ways;
const frontWords = strings.address.front;
const nameWords = strings.address.name;

type Choice = keyof typeof words.names;
/** In the order they are shown. For the server the two in the middle are the same. */
const choices: Record<Choice, AddressWay> = { name: "name", proxy: "front", tailnet: "front", own: "own" };
export type FormProps = { choice: Choice; here: AddressStatus["here"]; onBack: () => void; onProposed: () => void };
/** What is entered for each way. The server refuses a way that is missing here, so it is shown but cannot be chosen. */
const forms: { [W in AddressWay]?: (props: FormProps) => ReactNode } = { front: FrontForm, name: NameForm, own: OwnForm };

/** The ways to an address with https, what each costs and who learns of it, and then the steps of the one that was chosen. */
export function Ways({ status: { here, current }, onProposed }: { status: AddressStatus; onProposed: () => void }) {
  const name = useId();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [entering, setEntering] = useState(false);
  const Form = choice && forms[choices[choice]];
  if (entering && choice && Form) return <Part title={words.names[choice]}><Form choice={choice} here={here} onBack={() => setEntering(false)} onProposed={onProposed} /></Part>;
  return (
    <Part title={current ? words.another : words.title}>
      <div className="address-ways" role="radiogroup" aria-label={words.title}>
        {(Object.keys(choices) as Choice[]).map((each) => {
          const isReady = forms[choices[each]] !== undefined;
          return (
            <label key={each} className={isReady ? "radio-card" : "radio-card address-not-yet"}>
              <input type="radio" name={name} checked={each === choice} disabled={!isReady} onChange={() => setChoice(each)} />
              <span><strong>{words.names[each]}</strong> {isReady && each === "name" && <Badge tone="accent">{words.recommended}</Badge>}{!isReady && <small>{words.notYet}</small>}</span>
            </label>
          );
        })}
      </div>
      <div className="address-who" aria-live="polite">
        {choice && <dl className="facts-list"><div><dt>{words.cost}</dt><dd>{words.costs[choice]}</dd></div><div><dt>{words.learns}</dt><dd>{words.who[choice]}</dd></div></dl>}
      </div>
      <p className="help">{words.never}</p>
      <Button look="primary" blocked={choice ? null : words.choose} onClick={() => setEntering(true)}>{words.next}</Button>
    </Part>
  );
}

/** A proxy in front, on the NAS or of a private network. The person sets it up; the server only has to know its address. */
function FrontForm({ choice, here, onBack, onProposed }: FormProps) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isTailnet = choice === "tailnet";
  // Through a proxy the page does not see the port of the server itself.
  const port = here.secure ? null : new URL(here.url).port || "80";
  const text = address.trim();
  const propose = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      await changeAddress(() => call("address.propose", { way: "front", url: /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}` }));
      onProposed();
    }, setProblem);
    setBusy(false);
  };
  return (
    <form className="address-form" onSubmit={(event) => { event.preventDefault(); if (text && !busy) void propose(); }}>
      <p>{isTailnet ? frontWords.tailnetLead : frontWords.proxyLead}</p>
      <ol className="steps">
        {isTailnet
          ? frontWords.tailnet.map((step, index) => <li key={step}>{step}{index === 2 && <Command port={port} />}</li>)
          : frontWords.proxy(frontWords.port(port)).map((step) => <li key={step}>{step}</li>)}
      </ol>
      <TextField label={frontWords.address} help={frontWords.help} placeholder={frontWords.examples[isTailnet ? "tailnet" : "proxy"]} inputMode="url" autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={300} value={address} onChange={(next) => { setAddress(next); setProblem(null); }} />
      <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
      <div className="part-actions">
        <Button type="submit" look="primary" needsServer blocked={busy ? frontWords.trying : text ? null : frontWords.missing}>{busy ? frontWords.trying : frontWords.try}</Button>
        <Button onClick={onBack}>{strings.back}</Button>
      </div>
    </form>
  );
}

function Command({ port }: { port: string | null }) {
  const command = frontWords.command(port ?? "8080");
  return <><span className="command"><code>{command}</code><CopyButton iconOnly small text={command} label={frontWords.copyCommand} /></span>{port === null && <p className="help">{frontWords.portHelp}</p>}</>;
}

type Keeper = keyof typeof nameWords.services;
const keepers = Object.keys(nameWords.services) as (Keeper & NameService)[];
/** A name at a name service, and a certificate for it that the server gets and renews by itself. */
function NameForm({ here, onBack, onProposed }: FormProps) {
  const [service, setService] = useState<Keeper>("duckdns");
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [home, setHome] = useState(homeAt(here.url) ?? "");
  const [accepts, setAccepts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = !name.trim() || !token.trim() || !home.trim() ? nameWords.missing : accepts ? null : nameWords.missingTerms;
  const edit = (set: (value: string) => void) => (value: string) => { set(value); setProblem(null); };
  const propose = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      await changeAddress(() => call("address.propose", { way: "name", service, name: name.trim(), token: token.trim(), home: home.trim(), acceptTerms: true }));
      onProposed();
    }, setProblem);
    setBusy(false);
  };
  return (
    <form className="address-form" onSubmit={(event) => { event.preventDefault(); if (!missing && !busy) void propose(); }}>
      <SelectField label={nameWords.service} help={nameWords.about[service]} value={service} onChange={(next) => { setService(next as Keeper); setToken(""); setProblem(null); }}>
        {keepers.map((each) => <option key={each} value={each}>{nameWords.services[each]}</option>)}
      </SelectField>
      <ol className="steps">{nameWords.steps[service].map((step) => <li key={step}>{step}</li>)}</ol>
      <TextField label={nameWords.name} help={nameWords.nameHelp[service]} placeholder={nameWords.example[service]} inputMode="url" autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={253} value={name} onChange={edit(setName)} />
      <TextField label={nameWords.token} help={nameWords.tokenHelp} type="password" autoComplete="off" spellCheck={false} maxLength={500} value={token} onChange={edit(setToken)} />
      {service === "duckdns" && <Notice tone="warn">{nameWords.duckdnsToken}</Notice>}
      <TextField label={nameWords.home} help={nameWords.homeHelp} placeholder="192.168.1.20" autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={45} value={home} onChange={edit(setHome)} />
      <div>
        <label className="radio"><input type="checkbox" checked={accepts} onChange={(event) => setAccepts(event.target.checked)} /><span>{nameWords.terms}</span></label>
        <p className="help"><a href={nameWords.termsAddress} target="_blank" rel="noopener noreferrer">{nameWords.termsLink}</a></p>
      </div>
      <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
      <div className="part-actions">
        <Button type="submit" look="primary" needsServer blocked={busy ? nameWords.starting : missing}>{busy ? nameWords.starting : nameWords.start}</Button>
        <Button onClick={onBack}>{strings.back}</Button>
      </div>
    </form>
  );
}
