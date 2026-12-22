import type { Connector, Result } from "@newharness/protocol";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { openInBrowser, openTab, useHostBlock } from "../host.ts";
import { RequestError } from "../protocol-client.ts";
import { call, explain } from "../state/calls.ts";
import { putConnector } from "../state/connectors.ts";
import { strings } from "../strings.ts";
import "../styles/services.css";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { isWebAddress, signInEnd } from "./form.ts";

const words = strings.connectors;
const steps = strings.services;
type Answer = Result<"connectors.signIn">;
/** `scopes` is what was asked for, so that starting again asks for the same. */
type Started = Answer & { scopes: string[] | undefined; end: number };
/** `ended` when the sign-in under way cannot succeed any more. */
type Problem = { text: string; ended: boolean };
const startedNow = (answer: Answer, scopes: string[] | undefined): Started => ({ ...answer, scopes, end: signInEnd(answer.expiresAt, Date.now()) });

/**
 * Shows where the sign-in leads before opening it, and what to do afterwards. Where the service cannot send the browser back here,
 * the person brings the address of the page that did not open.
 */
export function SignInDialog({ connector, onClose }: { connector: Connector; onClose: () => void }) {
  const [started, setStarted] = useState<Started | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [opened, setOpened] = useState(false);
  const [switched, setSwitched] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [serviceDecides, setServiceDecides] = useState(false);
  const [address, setAddress] = useState("");
  // What was missing when the dialog opened. It is gone once the new sign-in is in use.
  const [missing] = useState(connector.wantsScope);
  const noBrowser = useHostBlock("open-browser");
  const { id, name, transport } = connector;
  const [more] = useState(() => missing?.split(" ").filter(Boolean) ?? []);
  /** What the first start asks for. With stored permissions, what was missing has to be named. */
  const first = transport.type === "remote" && transport.scopes?.length && more.length > 0 ? more : undefined;
  const secondsLeft = useSecondsLeft(started && !started.choose ? started.end : null);

  const show = useCallback((answer: Answer, scopes: string[] | undefined): void => {
    setStarted(startedNow(answer, scopes));
    if (answer.choose) setChosen([...new Set([...answer.choose.before, ...more])]);
    setProblem(null);
    setOpened(false);
    setSwitched(false);
    setAddress("");
  }, [more]);
  /** Starts it anew. What was started before stays on the screen if that fails, because it still counts. */
  const start = async (scopes: string[] | undefined, back: Answer["return"] | undefined): Promise<Answer | null> => {
    try {
      const answer = await call("connectors.signIn", { id, ...(scopes && { scopes }), ...(back && { return: back }) });
      show(answer, scopes);
      return answer;
    } catch (error) {
      setProblem({ text: explain(error), ended: started === null || problem?.ended === true });
      return null;
    }
  };
  useEffect(() => {
    let wanted = true;
    call("connectors.signIn", { id, ...(first && { scopes: first }) }).then((answer) => wanted && show(answer, first), (error: unknown) => wanted && setProblem({ text: explain(error), ended: true }));
    return () => {
      wanted = false;
    };
  }, [id, first, show]);
  const finished = opened && (missing === undefined ? connector.signedIn || connector.state !== "needs-sign-in" : connector.wantsScope === undefined);
  useEffect(() => {
    if (finished) onClose();
  }, [finished, onClose]);

  const isPaste = started?.return === "paste";
  const wanted = serviceDecides ? [] : chosen;
  /** The service brings the person back, so its page opens at once. */
  const openChosen = async (): Promise<void> => {
    const showTab = openTab();
    const next = await start(wanted, started?.return);
    const good = next !== null && isWebAddress(next.url);
    showTab(good ? next.url : null);
    setOpened(good);
  };
  const open = (url: string): void => {
    openInBrowser(url);
    setOpened(true);
  };
  const finish = async (): Promise<void> => {
    setProblem(null);
    try {
      putConnector(await call("connectors.finishSignIn", { id, address }));
      onClose();
    } catch (error) {
      // After a wrong paste, or without a connection, the same sign-in still counts.
      setProblem({ text: explain(error), ended: error instanceof RequestError && (error.code === "refused" || error.code === "unavailable") });
    }
  };
  const changeWay = async (): Promise<void> => {
    if (started && await start(started.scopes, isPaste ? "itself" : "paste")) setSwitched(true);
  };

  const cancel = <Button onClick={onClose}>{strings.cancel}</Button>;
  const alert = (text: string): ReactNode => <div role="alert"><Notice tone="error">{text}</Notice></div>;
  const body = (): ReactNode => {
    if (!started && !problem) return <><Loading /><div className="dialog-actions">{cancel}</div></>;
    if (!started || problem?.ended || secondsLeft === 0) {
      return (
        <>
          {alert(problem?.text ?? steps.over)}
          <div className="dialog-actions">{cancel}<ActionButton look="primary" action={() => start(started ? started.scopes : first, started?.return)}>{steps.startAgain}</ActionButton></div>
        </>
      );
    }
    const { url, choose } = started;
    if (!isWebAddress(url)) return <>{alert(words.badAddress)}<div className="dialog-actions">{cancel}</div></>;
    const { host } = new URL(url);
    if (choose) {
      const nothing = serviceDecides || chosen.length > 0 ? null : words.chooseFirst;
      return (
        <>
          <Permissions offered={choose.offered} chosen={chosen} serviceDecides={serviceDecides} onChange={(scopes) => { setServiceDecides(scopes === null); setChosen(scopes ?? []); }} />
          {!isPaste && <p className="help">{words.opens(host)}</p>}
          {problem && alert(problem.text)}
          <div className="dialog-actions">
            {cancel}
            {isPaste
              ? <ActionButton look="primary" blocked={nothing} action={() => start(wanted, started.return)}>{steps.goOn}</ActionButton>
              : <ActionButton look="primary" blocked={noBrowser ?? nothing} action={openChosen}>{words.openPage}</ActionButton>}
          </div>
        </>
      );
    }
    const openPage = <Button look={isPaste && opened ? "plain" : "primary"} blocked={noBrowser} onClick={() => open(url)}>{words.openPage}</Button>;
    const note = switched && !opened && <div role="status"><Notice>{isPaste ? steps.otherPaste : steps.otherItself}</Notice></div>;
    const otherWay = <div><ActionButton look="quiet" small className="other-way" action={changeWay}>{steps.otherWay}</ActionButton><p className="help">{steps.otherWayHelp}</p></div>;
    if (!isPaste) {
      return (
        <>
          {note}
          <p>{words.signInText(host)}</p>
          <FullAddress url={url} />
          {opened && <Loading label={words.waiting} />}
          {problem && alert(problem.text)}
          {otherWay}
          <div className="dialog-actions">{cancel}{openPage}</div>
        </>
      );
    }
    const pasteFirst = address.trim() ? null : steps.pasteFirst;
    const [before, begin, after] = steps.copyStep(steps.addressStart);
    return (
      <form onSubmit={(event) => { event.preventDefault(); if (!pasteFirst) void finish(); }}>
        {note}
        <ol className="sign-in-steps" aria-label={steps.steps}>
          <li>
            <p>{steps.openStep(host)}</p>
            {openPage}
            <details><summary>{steps.showAddress}</summary><FullAddress url={url} /></details>
          </li>
          <li><p>{steps.failsStep} <strong>{steps.expected}</strong> {steps.failsStay}</p></li>
          <li><p>{before}<code>{begin}</code>{after}</p></li>
        </ol>
        <TextField label={steps.field} className="mono" value={address} onChange={setAddress} placeholder="http://localhost:47813/return?code=..." maxLength={8000} inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} />
        {problem && alert(problem.text)}
        {secondsLeft !== null && <p className="help time-left">{steps.left(secondsLeft >= 60 ? strings.time.minutes(Math.floor(secondsLeft / 60)) : strings.time.seconds(secondsLeft))}</p>}
        {otherWay}
        <div className="dialog-actions dialog-actions-stay">{cancel}<ActionButton look={opened ? "primary" : "plain"} blocked={pasteFirst} action={finish}>{steps.finish}</ActionButton></div>
      </form>
    );
  };
  return <Dialog title={words.signInTitle(name)} onClose={onClose}>{body()}</Dialog>;
}

/** What the assistant may do at the service. `null` leaves it to the service. */
function Permissions({ offered, chosen, serviceDecides, onChange }: { offered: string[]; chosen: string[]; serviceDecides: boolean; onChange: (scopes: string[] | null) => void }) {
  return (
    <>
      <p>{words.chooseText}</p>
      <div role="group" aria-label={words.permissions}>
        <ul className="host-list">
          {offered.map((scope) => <li key={scope}><label className="radio"><input type="checkbox" checked={chosen.includes(scope)} onChange={(event) => onChange(event.target.checked ? [...chosen, scope] : chosen.filter((each) => each !== scope))} /><code>{scope}</code></label></li>)}
        </ul>
        <label className="radio"><input type="radio" checked={serviceDecides} onChange={() => onChange(null)} />{words.serviceDecides}</label>
      </div>
    </>
  );
}

/** Whole seconds until `end`, looked at again every second. Null when nothing is running. */
function useSecondsLeft(end: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (end === null) return;
    const tick = (): void => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [end]);
  return end === null ? null : Math.max(0, Math.ceil((end - now) / 1000));
}

export function FullAddress({ url }: { url: string }) {
  return <div className="secret"><span className="card-label">{words.address}</span><code className="full-address">{url}</code><CopyButton iconOnly small text={url} /></div>;
}
