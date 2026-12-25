import type { Offer } from "@newharness/protocol";
import { type ReactNode, useState } from "react";
import { RequestError } from "../protocol-client.ts";
import { attempt } from "../state/calls.ts";
import { addOffer, readOffer, type ReadOffer, saveOffer, useLoadedOffers, useOffers, withdrawOffer } from "../state/offers.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useSharing } from "../state/shares.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { DiffView } from "../ui/diff-view.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, Notice } from "../ui/parts.tsx";
import "../styles/offers.css";

const words = strings.offers;
type Kind = Offer["kind"];
/** What the person has and could offer. The hash is that of its content now, where it is known. */
export type Offerable = { kind: Kind; id: string; name: string; hash?: string };

/** Whether this person can offer anything to others: sharing is on, or they are an administrator, who can offer to everybody at any time. */
export function useMayOffer(): boolean {
  const [sharing, isAdministrator] = [useSharing(), useIsAdministrator()];
  return sharing || isAdministrator;
}
const mineOf = (offers: readonly Offer[], { kind, name }: Offerable): Offer | undefined => offers.find((offer) => offer.mine && offer.kind === kind && offer.name === name);
export const useMyOffer = (what: Offerable): Offer | undefined => mineOf(useOffers(what.kind), what);

/** Offers a helper or a skill as it is now, or puts that in place of what was offered before. */
export function OfferDialog({ what, before, onClose }: { what: Offerable; before: Offer | undefined; onClose: () => void }) {
  const [sharing, isAdministrator] = [useSharing(), useIsAdministrator()];
  const [forAll, setForAll] = useState(before?.forAll ?? !sharing);
  const [problem, attemptHere] = useAttemptHere();
  const { kind, id, name } = what;
  const send = (): Promise<unknown> => attemptHere(async () => { await saveOffer({ kind, id, forAll: forAll || !sharing }); showToast("info", words.saved(name)); onClose(); });
  return (
    <Dialog title={before ? words.renewTitle(name) : words.offerTitle(name)} onClose={onClose}>
      <p>{kind === "helper" ? words.helperText : words.skillText}</p>
      <p className="help">{before ? words.renewText : words.later}</p>
      {isAdministrator && (sharing ? (
        <label className="radio offer-all"><input type="checkbox" checked={forAll} onChange={({ target }) => setForAll(target.checked)} /><span>{words.forAll}<small className="help">{kind === "helper" ? words.forAllHelper : words.forAllSkill}</small></span></label>
      ) : <Notice>{words.onlyForAll}{kind === "helper" && ` ${words.forAllHelper}`}</Notice>)}
      {problem}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" action={send}>{before ? words.renew : words.send}</ActionButton>
      </div>
    </Dialog>
  );
}

/** What this person offers, and what others offer that can be added. Not there while there is neither. `have` is what the person has now, to see what changed since. */
export function OfferLists({ kind, have, className }: { kind: Kind; have: readonly Offerable[]; className?: string }) {
  useLoadedOffers();
  const all = useOffers(kind);
  const mine = all.filter((offer) => offer.mine);
  // A helper for everybody stands in the list of helpers already.
  const others = all.filter((offer) => !offer.mine && !(kind === "helper" && offer.forAll));
  return (
    <>
      {others.length > 0 && <Group title={words.others} className={className}>{others.map((offer) => <OthersRow key={offer.id} offer={offer} />)}</Group>}
      {mine.length > 0 && <Group title={words.mine} className={className}>{mine.map((offer) => <MyRow key={offer.id} offer={offer} source={have.find((each) => each.name === offer.name)} />)}</Group>}
    </>
  );
}
const Group = ({ title, className, children }: { title: string; className: string | undefined; children: ReactNode }) => (
  <section className={className} aria-label={title}><h2 className="group-title">{title}</h2><ul className="rows">{children}</ul></section>
);

function OthersRow({ offer }: { offer: Offer }) {
  const { name, about, by, forAll, added } = offer;
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{name}</h3>
        <p className="skill-text">{about}</p>
        <p className="facts"><span>{words.by(by)}</span></p>
        {(added || forAll) && <p className="badges">{added && <Badge tone="ok">{words.added}</Badge>}{forAll && <Badge>{words.everybody}</Badge>}</p>}
      </div>
      <div className="row-actions"><LookAtOffer offer={offer} /></div>
    </li>
  );
}
function MyRow({ offer, source }: { offer: Offer; source: Offerable | undefined }) {
  const { id, kind, name, about, forAll, hash, updatedAt } = offer;
  const [open, setOpen] = useState<"change" | "withdraw" | null>(null);
  const mayOffer = useMayOffer();
  const close = (): void => setOpen(null);
  const withdraw = async (): Promise<void> => { await attempt(() => withdrawOffer(id)); close(); };
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{name}</h3>
        <p className="skill-text">{about}</p>
        <p className="facts"><span>{words.since(formatWhen(updatedAt))}</span></p>
        <p className="badges">{forAll && <Badge>{words.everybody}</Badge>}{source?.hash && source.hash !== hash && <Badge tone="warn">{words.changedSince}</Badge>}</p>
      </div>
      <div className="row-actions">
        {source && mayOffer && <Button small look="quiet" needsServer aria-label={`${words.renew}: ${name}`} onClick={() => setOpen("change")}>{words.renew}</Button>}
        <Button small look="quiet" needsServer aria-label={words.withdrawOf(name)} onClick={() => setOpen("withdraw")}>{words.withdraw}</Button>
      </div>
      {open === "change" && source && <OfferDialog what={source} before={offer} onClose={close} />}
      {open === "withdraw" && <ConfirmDialog danger title={words.withdrawTitle(name)} text={forAll && kind === "helper" ? words.withdrawAll : words.withdrawText} action={words.withdraw} onClose={close} onConfirm={() => void withdraw()} />}
    </li>
  );
}

/** The button that opens an offer. Beside a copy it says that a newer version is there. */
export function LookAtOffer({ offer, newer = false }: { offer: Pick<Offer, "id" | "kind" | "name">; newer?: boolean }) {
  const [read, setRead] = useState<ReadOffer | null>(null);
  return (
    <>
      <ActionButton small look="quiet" aria-label={(newer ? words.lookNewerAt : words.lookAt)(offer.name)} action={() => attempt(async () => setRead(await readOffer(offer.id)))}>{newer ? words.lookNewer : words.look}</ActionButton>
      {read && <TakeDialog offer={offer} from={read} onClose={() => setRead(null)} />}
    </>
  );
}

/** The whole content of an offer. Adding it adds exactly what is shown here. */
function TakeDialog({ offer: { id, kind, name }, from, onClose }: { offer: Pick<Offer, "id" | "kind" | "name">; from: ReadOffer; onClose: () => void }) {
  const [read, setRead] = useState(from);
  const [again, setAgain] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const known = useOffers(kind).find((offer) => offer.id === id);
  // What it was when the dialog opened: once it is added, the dialog closes and says so.
  const [added] = useState(known?.added ?? false);
  const { text, diff, files, warnings, hash } = read;
  const scripts = files.length > 0;
  const add = (): Promise<unknown> => attemptHere(async () => {
    try {
      await addOffer(id, hash);
      showToast("info", (added ? words.renewed : words.taken)(name));
      onClose();
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== "conflict") throw error;
      const now = await readOffer(id);
      // The name can be taken as well. Then nothing changed, and the server's words say it.
      if (now.hash === hash) throw error;
      setRead(now);
      setAgain(true);
    }
  });
  const intro = kind === "helper" ? words.helperIntro : words.skillIntro;
  const same = added && !diff && files.every(({ change }) => change === "same");
  return (
    <Dialog wide title={name} onClose={onClose}>
      <p className="help">{added ? `${words.newerIntro}${kind === "helper" ? ` ${words.notesStay}` : ""}` : intro(known?.by ?? "")}</p>
      {again && <div role="alert"><Notice tone="warn">{words.changedNow}</Notice></div>}
      {warnings.length > 0 && <Notice tone="warn"><strong>{strings.skills.warnings}</strong><ul className="plain-list">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></Notice>}
      {diff ? (
        <section aria-label={words.differs}>
          <h3>{words.differs}</h3>
          <div className="offer-diff"><DiffView diff={diff} label={kind === "helper" ? `${name}.md` : "SKILL.md"} /></div>
          <details className="file"><summary>{words.text}</summary><pre className="subject" tabIndex={0}><code>{text}</code></pre></details>
        </section>
      ) : (
        <section aria-label={words.text}>
          <h3>{words.text}</h3>
          {same && <p className="help">{words.same}</p>}
          <pre className="subject instructions" tabIndex={0}><code>{text}</code></pre>
        </section>
      )}
      {scripts && (
        <section aria-label={strings.skills.files}>
          <h3>{strings.skills.files} <Badge>{files.length}</Badge></h3>
          {files.map(({ path, text: content, diff: changes, change }) => (
            <details key={path} className="file">
              <summary><code>{path}</code>{added && change !== "same" && <> <Badge tone={change === "new" ? "accent" : "warn"}>{words.changes[change]}</Badge></>}</summary>
              {change === "removed" ? <p className="help">{words.fileGone}</p> : content === null ? <p className="help">{strings.skills.binary}</p>
                : changes ? <div className="offer-diff"><DiffView diff={changes} label={path} /></div> : <pre className="subject" tabIndex={0}><code>{content}</code></pre>}
            </details>
          ))}
        </section>
      )}
      {problem}
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={onClose}>{strings.close}</Button>
        {!same && <ActionButton look="primary" busyLabel={strings.saving} action={add}>{added ? words.take : words.add}</ActionButton>}
      </div>
    </Dialog>
  );
}
