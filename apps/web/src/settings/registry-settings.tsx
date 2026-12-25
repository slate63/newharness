import { useEffect, useId, useState } from "react";
import { call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { TextField } from "../ui/field.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";
import { hostToAllow } from "./web-form.ts";

const words = strings.market.setting;

/** Where people may look for MCP servers besides the list that ships with the app. Empty means nowhere. */
export function RegistryPart({ allowedPrivate }: { allowedPrivate: readonly string[] }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [done, setDone] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const id = useId();
  useEffect(() => {
    let wanted = true;
    call("market.registry", {}).then(({ address }) => { if (wanted) setSaved(address); }, (error: unknown) => { if (wanted) setFailed(explain(error)); });
    return () => { wanted = false; };
  }, []);
  const address = typed ?? saved ?? "", isChanged = saved !== null && address.trim() !== saved;
  const host = address.trim() ? hostToAllow(address, allowedPrivate) : null;
  const edit = (next: string): void => { setTyped(next); setAllowPrivate(false); setDone(false); };
  const save = (): Promise<unknown> => attemptHere(async () => {
    const { address: now } = await call("market.saveRegistry", { address: address.trim(), allowPrivate });
    setSaved(now); setTyped(null); setAllowPrivate(false); setDone(true);
  });
  return (
    <Part title={words.title} help={words.help}>
      {saved === null ? (failed ? <Notice tone="error">{failed}</Notice> : <Loading />) : (
        <>
          <TextField label={words.address} type="url" spellCheck={false} maxLength={500} placeholder={words.example} value={address} onChange={edit} />
          <p className="help">{words.facts}</p>
          {host && (
            <div>
              <label className="radio"><input type="checkbox" aria-describedby={id} checked={allowPrivate} onChange={(event) => setAllowPrivate(event.target.checked)} />{words.private}</label>
              <p className="help" id={id}>{strings.web.privateHelp(host)}</p>
            </div>
          )}
          {problem}
          <div className="part-actions">
            <ActionButton look="primary" busyLabel={strings.saving} blocked={!isChanged ? strings.saved : host && !allowPrivate ? words.tick : null} action={save}>{strings.save}</ActionButton>
            <span className="help" role="status">{isChanged ? strings.settings.unsaved : done ? words.saved : ""}</span>
          </div>
        </>
      )}
    </Part>
  );
}
