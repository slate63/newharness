import type { NoticeText, Params } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { hostToAllow } from "../settings/web-form.ts";
import { attempt, call } from "../state/calls.ts";
import { connectors, loadConnectors } from "../state/connectors.ts";
import { loadNoticeServer, noticeServer } from "../state/notice-devices.ts";
import { nameHere, switchOnPush } from "../state/push.ts";
import { routeAddress } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { CopyButton, Notice } from "../ui/parts.tsx";

const words = strings.notices.add;
type Way = "push" | "ntfy" | "webhook" | "email";
type New = Params<"notices.addDevice">;
const levels = Object.keys(words.levels) as NoticeText[];

/** How much leaves the server, with an example of each. */
export function LevelChoice({ value, onChange }: { value: NoticeText; onChange: (level: NoticeText) => void }) {
  const name = useId();
  return (
    <fieldset className="choices">
      <legend>{words.says}</legend>
      {levels.map((level) => {
        const [title, body] = words.examples[level];
        return (
          <label key={level} className="radio-card">
            <input type="radio" name={name} checked={level === value} onChange={() => onChange(level)} />
            <span><strong>{words.levels[level]}</strong> <small className="notice-example"><b>{title}</b> <span>{body}</span></small></span>
          </label>
        );
      })}
      <p className="help">{words.locked}</p>
    </fieldset>
  );
}

function urlOf(address: string): URL | null {
  const text = address.trim();
  return /^https?:\/\/./i.test(text) && URL.canParse(text) ? new URL(text) : null;
}
/** As the server lists it: always with a port, and without the final dot of a name. */
const placeOf = ({ hostname, port, protocol }: URL): string => `${hostname.replace(/\.$/, "")}:${port || (protocol === "https:" ? 443 : 80)}`;

/** `blocked` says why this browser cannot be told, and is null when it can. `onAdded` gets what to subscribe to, for ntfy. */
export function AddDevice({ blocked, onClose, onAdded }: { blocked: string | null; onClose: () => void; onAdded: (topic: { server: string; topic: string } | null) => void }) {
  // Only an administrator has it. Anyone else is told by the server when a host is not allowed.
  const hosts = useStore(noticeServer, (server) => server?.hosts);
  const [way, setWay] = useState<Way>(blocked === null ? "push" : "ntfy");
  const [name, setName] = useState(blocked === null ? nameHere : "");
  const isAdministrator = useIsAdministrator();
  const [address, setAddress] = useState("");
  const [text, setText] = useState<NoticeText>("nothing");
  const [more, setMore] = useState({ token: "", topic: "", header: "", value: "" });
  const [ticks, setTicks] = useState({ place: "", allow: false, home: false });
  const [account, setAccount] = useState("");
  // Only an account of this person's own that can send. Whether it is switched on is for the server to say.
  const known = useStore(connectors, (state) => state.list);
  const accounts = (known ?? []).filter(({ scope, transport }) => scope === "personal" && transport.type === "account" && Boolean(transport.mail?.smtp));
  useEffect(() => { if (way === "email") void attempt(loadConnectors, () => undefined); }, [way]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const group = useId();

  const url = urlOf(address), place = url && placeOf(url);
  const asks = place !== null && hosts !== undefined && !hosts.some(({ host }) => host === place);
  // A tick is given to one host and does not go over to the next.
  const { allow, home } = ticks.place === place ? ticks : { allow: false, home: false };
  const tick = (next: { allow?: boolean; home?: boolean }): void => { setProblem(null); setTicks({ allow, home, ...next, place: place ?? "" }); };
  const add = (next: Partial<typeof more>): void => { setProblem(null); setMore((all) => ({ ...all, ...next })); };
  const { problems } = words;
  const missing = !name.trim() ? problems.name : way === "email" ? (accounts.some(({ id }) => id === account) ? null : problems.account) : way === "push" ? null : !url || !place ? problems.address
    : way === "ntfy" && !/^[-_A-Za-z0-9]{0,64}$/.test(more.topic.trim()) ? problems.topic
    : way === "webhook" && more.value.trim() && !more.header.trim() ? problems.header
    : way === "webhook" && more.header.trim() && !more.value.trim() ? problems.value
    : asks && !allow ? problems.allow(place) : asks && !home && hostToAllow(url.href, []) ? problems.home(place) : null;

  const save = async (): Promise<void> => {
    if (way === "push") {
      setBusy(true);
      setProblem(null);
      const added = await attempt(() => switchOnPush(name.trim(), text), setProblem);
      setBusy(false);
      if (added) onAdded(null);
      return;
    }
    if (way === "email") {
      setBusy(true);
      setProblem(null);
      const added = await attempt(() => call("notices.addDevice", { kind: way, name: name.trim(), text, account }), setProblem);
      setBusy(false);
      if (added) onAdded(null);
      return;
    }
    if (!url) return;
    setBusy(true);
    setProblem(null);
    const token = more.token.trim(), topic = more.topic.trim(), header = more.header.trim();
    const common = { name: name.trim(), url: address.trim(), text, ...(asks && { allow: { home } }) };
    const input: New = way === "ntfy" ? { kind: way, ...common, ...(token && { token }), ...(topic && { topic }) } : { kind: way, ...common, ...(header && { header: { name: header, value: more.value.trim() } }) };
    const added = await attempt(() => call("notices.addDevice", input), setProblem);
    // The host may have joined the list, or left it since this was opened.
    if (hosts) void attempt(loadNoticeServer, () => undefined);
    setBusy(false);
    if (added) onAdded(added.topic === null ? null : { server: url.origin, topic: added.topic });
  };
  const learns = way === "push" ? words.reads.push : way === "email" ? words.reads.email : !url || !place ? null : way === "webhook" ? words.reads.webhook(url.host) : (
    <>{words.reads.ntfy(url.host)} {url.hostname === "ntfy.sh" ? words.public : <>{words.ownBefore}<code>upstream-base-url: https://ntfy.sh</code>{words.ownAfter}</>}</>
  );
  return (
    <Dialog title={words.title} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!busy && !missing) void save(); }}>
        <fieldset className="choices">
          <legend>{words.way}</legend>
          <label className={blocked === null ? "radio-card" : "radio-card notice-blocked"}>
            <input type="radio" name={group} disabled={blocked !== null} checked={way === "push"} onChange={() => { setWay("push"); setName((now) => now || nameHere()); setProblem(null); }} />
            <span><strong>{strings.notices.devices.kinds.push}</strong> <small>{blocked ?? words.push}{blocked === strings.notices.push.needsSafe && isAdministrator && <> <a href={routeAddress({ screen: "settings", section: "address" })}>{words.toAddress}</a></>}</small></span>
          </label>
          {(["ntfy", "webhook", "email"] as const).map((each) => (
            <label key={each} className="radio-card"><input type="radio" name={group} checked={each === way} onChange={() => { setWay(each); setProblem(null); }} /><span><strong>{strings.notices.devices.kinds[each]}</strong> <small>{words[each]}</small></span></label>
          ))}
        </fieldset>
        <TextField label={words.name} placeholder={words.nameExample} maxLength={100} autoComplete="off" autoFocus value={name} onChange={setName} />
        {way === "push" ? null : way !== "email" ? (
          <TextField label={words.address} help={way === "ntfy" ? words.ntfyHelp : words.webhookHelp} type="url" maxLength={way === "ntfy" ? 300 : 2000} spellCheck={false} autoComplete="off" value={address} onChange={(next) => { setAddress(next); setProblem(null); }} />
        ) : known !== null && accounts.length === 0 ? (
          <Notice action={<a href={routeAddress({ screen: "connectors", id: null })}>{words.toAccounts}</a>}>{words.noAccount}</Notice>
        ) : (
          <SelectField label={words.account} help={words.accountHelp} value={account} onChange={(next) => { setAccount(next); setProblem(null); }}>
            <option value="">{words.chooseAccount}</option>
            {accounts.map(({ id, name: title }) => <option key={id} value={id}>{title}</option>)}
          </SelectField>
        )}
        <div className="web-said" aria-live="polite">{learns && <Notice icon="network">{learns}</Notice>}</div>
        {asks && way !== "email" && way !== "push" && (
          <div>
            <label className="radio"><input type="checkbox" checked={allow} onChange={(event) => tick({ allow: event.target.checked })} /><span>{words.allow(place)}</span></label>
            <label className="radio"><input type="checkbox" checked={home} onChange={(event) => tick({ home: event.target.checked })} /><span>{words.home}</span></label>
          </div>
        )}
        <LevelChoice value={text} onChange={setText} />
        {way !== "email" && way !== "push" && <details key={way} className="custom-settings">
          <summary>{way === "ntfy" ? words.ntfyMore : words.webhookMore}</summary>
          <div className="custom-fields">
            {way === "ntfy" ? (
              <>
                <TextField label={words.token} help={words.tokenHelp} type="password" maxLength={200} autoComplete="off" value={more.token} onChange={(token) => add({ token })} />
                <TextField label={words.topic} help={words.topicHelp} maxLength={64} spellCheck={false} autoCapitalize="none" autoComplete="off" value={more.topic} onChange={(topic) => add({ topic })} />
              </>
            ) : (
              <>
                <TextField label={words.header} placeholder="X-Gotify-Key" maxLength={100} spellCheck={false} autoCapitalize="none" autoComplete="off" value={more.header} onChange={(header) => add({ header })} />
                <TextField label={words.value} help={words.valueHelp} type="password" maxLength={1000} autoComplete="off" value={more.value} onChange={(value) => add({ value })} />
              </>
            )}
          </div>
        </details>}
        <div className="web-said" role="status">{problem ? <Notice tone="error">{problem}</Notice> : missing && <p className="help">{missing}</p>}</div>
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={busy ? strings.saving : missing}>{strings.notices.devices.add}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The server never shows the topic again, so this is the one time it can be read. */
export function TopicDialog({ server, topic, onClose }: { server: string; topic: string; onClose: () => void }) {
  const say = strings.notices.topic;
  return (
    <Dialog title={say.title} onClose={onClose}>
      <p>{say.text}</p>
      <div className="secret"><span className="card-label">{say.server}</span><code>{server}</code><CopyButton iconOnly small text={server} label={say.copyServer} /></div>
      <div className="secret"><span className="card-label">{say.topic}</span><code>{topic}</code><CopyButton iconOnly small text={topic} label={say.copyTopic} data-autofocus /></div>
      <Notice tone="warn">{say.once}</Notice>
      <div className="dialog-actions"><Button look="primary" onClick={onClose}>{say.haveIt}</Button></div>
    </Dialog>
  );
}
