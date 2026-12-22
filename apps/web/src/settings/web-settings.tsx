import type { WebSettings } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { webStatus } from "../state/web.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { formatNumber, formatRate } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";
import { formOf, hostToAllow, problemsOf, takesKey, type WebForm, type WebLevel, type WebService, webChange } from "./web-form.ts";
import "../styles/web.css";

const words = strings.web;
const levels = Object.keys(words.levels) as WebLevel[];
const services = Object.keys(words.services) as WebService[];
type Outcome = { tone: "info" | "error"; text: string };

/** Whether the assistant may use the web, and which service searches. `allowedPrivate` is the server's list of private addresses. */
export function WebPart({ allowedPrivate }: { allowedPrivate: readonly string[] }) {
  const status = useStore(webStatus);
  const offline = useStore(serverInfo, ({ info }) => info?.offline ?? false);
  const [saved, setSaved] = useState<WebSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Asked again when the settings change anywhere.
  useEffect(() => {
    let wanted = true;
    call("web.settings", {}).then((found) => { if (wanted) { setSaved(found); setProblem(null); } }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, [status]);
  return (
    <Part title={words.title}>
      {offline && <Notice tone="warn">{words.offline}</Notice>}
      {saved ? <WebFields saved={saved} allowedPrivate={allowedPrivate} onSaved={setSaved} /> : problem ? <Notice tone="error">{problem}</Notice> : <Loading />}
    </Part>
  );
}

function WebFields({ saved, allowedPrivate, onSaved }: { saved: WebSettings; allowedPrivate: readonly string[]; onSaved: (settings: WebSettings) => void }) {
  // Only what the person touched. Every other field goes on showing what is saved, also when that changes elsewhere.
  const [edits, setEdits] = useState<Partial<WebForm>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const name = useId();
  const form = { ...formOf(saved), ...edits };
  const { level, service } = form;
  const change = webChange(form, saved);
  const changed = Object.keys(change).length > 0;
  const problems = problemsOf(form, saved, allowedPrivate);
  const missing = Object.values(problems)[0] ?? null;
  const searches = level === "search";
  const privateHost = searches && service === "searxng" ? hostToAllow(form.address, allowedPrivate) : null;
  const keyKept = saved.hasKey && searches && service === saved.provider;

  const edit = (next: Partial<WebForm>): void => { setOutcome(null); setEdits((all) => ({ ...all, ...next })); };
  // A key belongs to one service, and a tick to one address.
  const choose = (next: WebService): void => edit({ service: next, key: "", allowPrivate: false });
  const tell = (text: string): void => setOutcome({ tone: "error", text });
  const run = (): Promise<unknown> => attempt(async () => {
    setOutcome(null);
    if (changed) {
      onSaved(await call("web.saveSettings", change));
      // What was typed meanwhile is kept.
      setEdits((now) => (now === edits ? {} : now));
      if (!searches) return setOutcome({ tone: "info", text: strings.saved });
    }
    const { ok, results, ms, problem } = await call("web.test", {});
    setOutcome(ok ? { tone: "info", text: words.results(results, formatRate(Math.max(ms / 1000, 0.1))) } : { tone: "error", text: problem });
    onSaved(await call("web.settings", {}));
  }, tell);

  return (
    <>
      <div className="web-choices" role="radiogroup" aria-label={words.title}>
        {levels.map((each) => (
          <label key={each} className="radio-card">
            <input type="radio" name={`${name}-level`} checked={each === level} onChange={() => edit({ level: each })} />
            <span><strong>{words.levels[each]}</strong><small>{words.levelHelp[each]}</small></span>
          </label>
        ))}
      </div>
      {searches && (
        <div className="web-choices web-services" role="radiogroup" aria-label={words.service}>
          {services.map((each) => (
            <label key={each} className="radio-card">
              <input type="radio" name={`${name}-service`} checked={each === service} onChange={() => choose(each)} />
              <strong>{words.services[each]}</strong>
            </label>
          ))}
        </div>
      )}
      <div className="web-said" aria-live="polite">
        {searches && service && <Notice tone="warn" icon="network">{words.learns[service]}</Notice>}
        {saved.hasKey && !keyKept && !form.key.trim() && <p className="help">{words.keyRemoved}</p>}
      </div>
      {searches && takesKey(service) && (
        <TextField label={words.key} type="password" autoComplete="off" spellCheck={false} maxLength={500} placeholder={keyKept ? words.keySaved : undefined} help={words.keyHelp} value={form.key} onChange={(key) => edit({ key })} />
      )}
      {searches && service === "searxng" && (
        <>
          <TextField label={words.address} type="url" spellCheck={false} maxLength={500} placeholder={words.addressExample} value={form.address} onChange={(address) => edit({ address, allowPrivate: false })} />
          {privateHost && (
            <div>
              <label className="radio"><input type="checkbox" aria-describedby={`${name}-private`} checked={form.allowPrivate} onChange={(event) => edit({ allowPrivate: event.target.checked })} />{words.allowPrivate}</label>
              <p className="help" id={`${name}-private`}>{words.privateHelp(privateHost)}</p>
            </div>
          )}
        </>
      )}
      {level !== "off" && (
        <>
          <div className="grid-two web-fields">
            {searches && <TextField label={words.country} help={words.countryHelp} problem={problems.country} spellCheck={false} autoCapitalize="none" value={form.country} onChange={(country) => edit({ country })} />}
            <TextField label={words.language} help={words.languageHelp} problem={problems.language} spellCheck={false} autoCapitalize="none" value={form.language} onChange={(language) => edit({ language })} />
            {searches && <TextField label={words.perMonth} problem={problems.perMonth} inputMode="numeric" value={form.perMonth} onChange={(perMonth) => edit({ perMonth })} />}
            {searches && <TextField label={words.perDay} problem={problems.perDay} inputMode="numeric" value={form.perDay} onChange={(perDay) => edit({ perDay })} />}
          </div>
          <TextArea label={words.blocked} help={words.blockedHelp} problem={problems.blocked} rows={3} spellCheck={false} className="mono" value={form.blocked} onChange={(blocked) => edit({ blocked })} />
        </>
      )}
      <div className="part-actions">
        <ActionButton look="primary" busyLabel={searches ? words.testing : strings.saving} blocked={missing ?? (changed || searches ? null : strings.saved)} action={run}>{!searches ? strings.save : changed ? words.saveAndTest : words.test}</ActionButton>
        {(changed || missing) && <Button onClick={() => { setEdits({}); setOutcome(null); }}>{strings.cancel}</Button>}
        {(changed || missing) && <span className="help">{missing ?? strings.settings.unsaved}</span>}
      </div>
      <div className="web-said" role="status">{outcome && <Notice tone={outcome.tone}>{outcome.text}</Notice>}</div>
      {searches && saved.provider !== "none" && <p className="help">{words.used(formatNumber(saved.usedThisMonth), formatNumber(saved.searchesPerMonth))}</p>}
    </>
  );
}
