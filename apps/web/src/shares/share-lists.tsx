import type { Share } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { routeAddress } from "../state/route.ts";
import { link } from "../state/session.ts";
import { loadShares, shares, takeShare, useSharing } from "../state/shares.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { formatDay, formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { ShareDialog } from "./share-dialog.tsx";
import "../styles/shares.css";

const words = strings.shares;
const endOf = (endsAt: string | null): string => (endsAt === null ? words.noEnd : words.until(formatDay(endsAt)));

/** What others share with this person. It is not there while nobody does. */
export function SharedWithMeList() {
  const isOn = useSharing();
  const online = useStore(link, ({ status }) => status === "open");
  const list = useStore(shares, (state) => state.withMe);
  useEffect(() => { if (isOn && online) void attempt(loadShares); }, [isOn, online]);
  if (!isOn || !list?.length) return null;
  return (
    <section className="share-list" aria-label={words.withMe}>
      <h2>{words.withMe}</h2>
      <ul className="library-list">
        {list.map(({ id, kind, title, by, at, endsAt, isNew }) => (
          <li key={id} className="library-row share-mine">
            <Icon name={kind === "chat" ? "comment" : "skill"} />
            <div className="library-text">
              <a className="library-name" href={routeAddress({ screen: "shared", id })}><bdi>{title || strings.panel.untitled}</bdi></a>
              <p className="library-facts">{words.kinds[kind]}, <bdi>{words.from(by)}</bdi>, {formatWhen(at)}, {endOf(endsAt)}</p>
            </div>
            {isNew && <span className="unread" title={words.isNew}><span className="visually-hidden">{words.isNew}</span></span>}
            <div className="library-actions"><ActionButton small look="quiet" aria-label={`${words.take[kind]}: ${title || strings.panel.untitled}`} busyLabel={words.taking} action={() => takeShare(id)}>{words.take[kind]}</ActionButton></div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MyShares() {
  const isOn = useSharing();
  const list = useStore(shares, (state) => state.mine);
  const [changing, setChanging] = useState<Share | null>(null);
  const [leaving, setLeaving] = useState<Share | null>(null);
  const [busy, setBusy] = useState(false);
  const withdraw = async (id: string): Promise<void> => {
    setBusy(true);
    await attempt(async () => { await call("shares.withdraw", { id }); await loadShares(); });
    setBusy(false);
    setLeaving(null);
  };
  if (!isOn || !list?.length) return null;
  return (
    <section className="share-list" aria-label={words.mine}>
      <h2>{words.mine}</h2>
      <ul className="library-list">
        {list.map((share) => {
          const title = share.title || strings.panel.untitled;
          return (
            <li key={share.id} className="library-row share-mine">
              <Icon name={share.kind === "chat" ? "comment" : "skill"} />
              <div className="library-text">
                <a className="library-name" href={routeAddress({ screen: "shared", id: share.id })}><bdi>{title}</bdi></a>
                <p className="library-facts">{words.kinds[share.kind]}, <bdi>{share.audience === "everyone" ? words.forEveryone : share.audience === "address" ? words.forAnyone : words.forPeople(share.people.map(({ name }) => name).join(", "))}</bdi>, {share.follows ? words.follows : words.still}, {endOf(share.endsAt)}</p>
                {share.problem && <Notice tone="warn">{share.problem}</Notice>}
              </div>
              <div className="library-actions">
                <Button small look="quiet" needsServer aria-label={`${words.change}: ${title}`} onClick={() => setChanging(share)}>{words.change}</Button>
                <Button small look="quiet" needsServer aria-label={`${words.withdraw}: ${title}`} onClick={() => setLeaving(share)}>{words.withdraw}</Button>
              </div>
            </li>
          );
        })}
      </ul>
      {changing && <ShareDialog source={{ conversationId: changing.conversationId, ...(changing.itemId !== null && { itemId: changing.itemId }), title: changing.title || strings.panel.untitled }} share={changing} onClose={() => setChanging(null)} />}
      {leaving && <ConfirmDialog danger busy={busy} title={words.withdrawTitle} text={words.withdrawText(leaving.title || strings.panel.untitled)} action={words.withdraw} onClose={() => setLeaving(null)} onConfirm={() => void withdraw(leaving.id)} />}
    </section>
  );
}
