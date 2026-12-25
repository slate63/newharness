import type { Params, Result, Share, SharedCopy } from "@newharness/protocol";
import { useEffect, useId, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { saveNow } from "../state/item-edits.ts";
import { loadShares } from "../state/shares.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { formatDay } from "../ui/format.ts";
import { ActionButton, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { CopyMessages } from "./copy-messages.tsx";
import "../styles/shares.css";

const words = strings.shares;
const mostPeople = 50;
/** `keep`: the end stays the day it is. */
const ends = ["7", "30", "90", "never"] as const;
type Ends = (typeof ends)[number] | "keep";
const daysOf = (chosen: Exclude<Ends, "keep">): 7 | 30 | 90 | null => (chosen === "never" ? null : (Number(chosen) as 7 | 30 | 90));

export type ShareSource = { conversationId: string; itemId?: string; title: string };
type Sent = Pick<Params<"shares.update">, "audience" | "follows" | "days">;

/** Shows a copy of an item or a chat to others here. With `share` it changes one that is there. */
export function ShareDialog({ source, share, onClose }: { source: ShareSource; share?: Share; onClose: () => void }) {
  const [people, setPeople] = useState<Result<"people.list"> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [audience, setAudience] = useState<Share["audience"]>(share?.audience ?? "people");
  /** The address of a copy for anyone, which is shown this once. */
  const [made, setMade] = useState<string | null>(null);
  const reach = useStore(serverInfo, ({ info }) => (info?.sharing === "address" ? (info.reach ?? "home") : null));
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(share?.people.map(({ id }) => id)));
  const [follows, setFollows] = useState(share?.follows ?? false);
  const [end, setEnd] = useState<Ends>(share ? "keep" : "30");
  const [preview, setPreview] = useState<Result<"shares.preview"> | null>(null);
  const [isAsking, setAsking] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const group = useId();
  const { conversationId, itemId, title } = source;
  useEffect(() => {
    let wanted = true;
    call("people.list", {}).then((found) => { if (wanted) setPeople(found); }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, []);

  const nobody = people?.length === 0;
  // One who left meanwhile cannot be chosen any more.
  const picked = people?.filter(({ id }) => chosen.has(id)).map(({ id }) => id) ?? [];
  const isPeople = audience === "people", isAddress = audience === "address";
  const hasAddress = share?.audience === "address";
  // What anyone can open has to end.
  const canKeep = share !== undefined && !(isAddress && share.endsAt === null);
  const offered = ends.filter((each) => !isAddress || each !== "never");
  const ending: Ends = (end === "keep" && !canKeep) || (end === "never" && isAddress) ? "30" : end;
  const block = !people || busy ? strings.loading : isPeople && nobody ? words.nobody : isPeople && !picked.length ? words.chooseSomebody : isPeople && picked.length > mostPeople ? words.tooMany : null;
  const toggle = (id: string): void => setChosen((all) => { const next = new Set(all); if (!next.delete(id)) next.add(id); return next; });

  /** What was typed a moment ago belongs to the copy too. */
  const look = async (): Promise<Result<"shares.preview">> => {
    if (itemId !== undefined) await saveNow(itemId);
    return call("shares.preview", { conversationId, ...(itemId !== undefined && { itemId }) });
  };
  const send = async (despiteSecrets: boolean): Promise<void> => {
    const sent: Sent = { audience: isPeople ? { to: "people", people: picked } : { to: audience }, follows, ...(ending !== "keep" && { days: daysOf(ending) }) };
    const { address } = share ? await call("shares.update", { id: share.id, ...sent, despiteSecrets })
      : await call("shares.create", { conversationId, ...(itemId !== undefined && { itemId }), audience: { to: "everyone" }, follows, days: 30, ...sent, despiteSecrets });
    if (address) {
      setAsking(null);
      setMade(address);
    } else onClose();
    showToast("info", share ? words.isChanged : words.isShared(title));
    await loadShares();
  };
  /** The lines are looked at first, so that the question can name them. For a share that is there the server decides, because it is about the copy that is shown. */
  const go = (despiteSecrets: boolean): Promise<unknown> => attempt(async () => {
    setBusy(true);
    try {
      if (!despiteSecrets) {
        const { secrets } = await look();
        if (!share && secrets.length) return setAsking(secrets);
      }
      await send(despiteSecrets);
    } catch (error) {
      if (!despiteSecrets && error instanceof Error && error.message === words.secretText) return setAsking([]);
      throw error;
    } finally { setBusy(false); }
  });
  const radio = (name: string, label: string, checked: boolean, choose: () => void, blocked = false) => <label className="radio"><input type="radio" name={`${group}-${name}`} checked={checked} disabled={blocked} onChange={choose} /><span>{label}</span></label>;
  if (made !== null) {
    return (
      <Dialog title={words.address.title} onClose={onClose} unsaved={false}>
        <p><strong>{words.address.once}</strong> {reach && words.reach[reach]}</p>
        <TextField label={words.address.label} value={made} readOnly onChange={() => undefined} onFocus={({ currentTarget }) => currentTarget.select()} />
        <div className="dialog-actions">
          <CopyButton look="primary" small={false} text={made} label={words.address.copy} />
          <Button onClick={onClose}>{strings.close}</Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={share ? words.changeTitle(title) : words.shareTitle(title)} onClose={onClose} unsaved={false}>
      {problem && <Notice tone="error">{problem}</Notice>}
      {!people && !problem && <Loading />}
      {people && (
        <form className="share-form" onSubmit={(event) => { event.preventDefault(); if (block === null) void go(false); }}>
          <fieldset>
            <legend>{words.who}</legend>
            {radio("who", words.chosen, isPeople, () => setAudience("people"), nobody)}
            {nobody && <p className="help">{words.nobody}</p>}
            {isPeople && !nobody && <ul className="share-people" aria-label={words.chosen}>{people.map(({ id, name }) => <li key={id}><label className="radio"><input type="checkbox" checked={chosen.has(id)} onChange={() => toggle(id)} /><span dir="auto">{name}</span></label></li>)}</ul>}
            {radio("who", words.everyone, audience === "everyone", () => setAudience("everyone"))}
            {(reach || hasAddress) && radio("who", words.anyone, isAddress, () => setAudience("address"), !reach)}
            {isAddress && reach && <p className="help">{words.reach[reach]} {words.anyoneHelp}{hasAddress && ` ${words.keepAddress}`}</p>}
          </fieldset>
          <fieldset>
            <legend>{words.what}</legend>
            {radio("what", words.asNow, !follows, () => setFollows(false))}
            {radio("what", words.follow, follows, () => setFollows(true))}
            {follows && <p className="help">{words.followHelp}</p>}
          </fieldset>
          <SelectField label={words.ends} value={ending} onChange={(value) => setEnd(value as Ends)}>
            {canKeep && <option value="keep">{words.keepEnd(share.endsAt === null ? words.neverEnds : formatDay(share.endsAt))}</option>}
            {offered.map((each) => <option key={each} value={each}>{each === "never" ? words.never : words.days(Number(each))}</option>)}
          </SelectField>
          <div><ActionButton small icon="search" action={() => attempt(async () => setPreview(await look()))}>{words.look}</ActionButton></div>
          <p className="help">{words.note}</p>
          <div className="dialog-actions">
            <Button onClick={onClose}>{strings.cancel}</Button>
            <Button type="submit" look="primary" needsServer blocked={block}>{share ? strings.save : words.share}</Button>
          </div>
        </form>
      )}
      {preview && <PreviewDialog {...preview} onClose={() => setPreview(null)} />}
      {isAsking && (
        <ConfirmDialog danger busy={busy} title={words.secretTitle} text={words.secretText} action={words.secretAction} onClose={() => setAsking(null)} onConfirm={() => void go(true)}>
          <SecretLines lines={isAsking} />
        </ConfirmDialog>
      )}
    </Dialog>
  );
}

const SecretLines = ({ lines }: { lines: readonly string[] }) => (lines.length ? <ul className="share-secrets">{lines.map((line) => <li key={line}><code dir="auto">{line}</code></li>)}</ul> : null);

/** Exactly what would be copied. The text of an item is shown as text, so nothing of it is drawn or run here. */
function PreviewDialog({ copy, secrets, onClose }: { copy: SharedCopy; secrets: string[]; onClose: () => void }) {
  return (
    <Dialog wide title={words.lookTitle} onClose={onClose} unsaved={false}>
      <p className="help">{words.lookHelp}</p>
      {secrets.length > 0 && <Notice tone="warn">{words.secretText.split(". ")[0]}.<SecretLines lines={secrets} /></Notice>}
      <div className="share-preview">
        {copy.kind === "chat" && <CopyMessages copy={copy} />}
        {copy.items.map((item, index) => <section key={index} aria-label={item.title || strings.panel.untitled}><h3><bdi>{item.title || strings.panel.untitled}</bdi> <small>{strings.panel.types[item.type]}</small></h3><pre tabIndex={0} dir="auto">{item.content}</pre></section>)}
      </div>
      <div className="dialog-actions"><Button onClick={onClose}>{strings.close}</Button></div>
    </Dialog>
  );
}
