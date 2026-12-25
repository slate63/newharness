import type { SharedCopy } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { RequestError } from "../protocol-client.ts";
import { call, explain } from "../state/calls.ts";
import { routeAddress } from "../state/route.ts";
import { shares, takeShare } from "../state/shares.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { formatDay, formatWhen } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { CopyMessages } from "./copy-messages.tsx";
import { SharedFrame } from "./shared-frame.tsx";
import "../styles/shares.css";

const words = strings.shares;
/** A browser cannot wait longer than this for one timer. */
const longestWait = 2 ** 31 - 1;

/** A copy that somebody shared, or one's own as the others see it. It is asked for again whenever the server says that something about shares changed, so a withdrawn one goes at once. */
export function SharedScreen({ id }: { id: string }) {
  const [{ copy, problem }, setShown] = useState<{ copy: SharedCopy | null; problem: { text: string; isGone: boolean } | null }>({ copy: null, problem: null });
  const me = useStore(serverInfo, ({ info }) => info?.user.username);
  const changes = useStore(shares, (state) => state.changes);
  const load = useCallback((isWanted: () => boolean = () => true): Promise<void> => call("shares.open", { id }).then(
    (found) => { if (isWanted()) setShown({ copy: found, problem: null }); },
    (error: unknown) => {
      if (!isWanted()) return;
      const isGone = error instanceof RequestError && (error.code === "not-found" || error.code === "refused");
      setShown((before) => ({ copy: isGone ? null : before.copy, problem: { text: explain(error), isGone } }));
    },
  ), [id]);
  useEffect(() => {
    let wanted = true;
    void load(() => wanted);
    return () => { wanted = false; };
  }, [load, changes]);
  const endsAt = copy?.endsAt ?? null;
  useEffect(() => {
    if (endsAt === null) return;
    const wait = Date.parse(endsAt) - Date.now() + 1000;
    if (wait > longestWait) return;
    const timer = setTimeout(() => void load(), Math.max(0, wait));
    return () => clearTimeout(timer);
  }, [endsAt, load]);
  return (
    <>
      <ScreenHead title={copy?.title || words.title} />
      <div className={copy?.kind === "item" ? "screen-body shared shared-item" : "screen-body shared"}>
        {problem && <Notice tone={problem.isGone ? "info" : "error"} action={problem.isGone ? <a href={routeAddress({ screen: "library", id: null })}>{words.toLibrary}</a> : <ActionButton small action={() => load()}>{strings.retry}</ActionButton>}><span role="status">{problem.text}</span></Notice>}
        {!copy && !problem && <Loading />}
        {copy && (
          <>
            <p className="help"><bdi>{words.by(copy.by, formatWhen(copy.at))}</bdi>{copy.endsAt && `, ${words.until(formatDay(copy.endsAt))}`}. {words.copyNote}</p>
            {copy.by !== me && <div className="share-take"><ActionButton small icon={copy.kind === "chat" ? "comment" : "library"} busyLabel={words.taking} action={() => takeShare(id)}>{words.take[copy.kind]}</ActionButton></div>}
            {copy.kind === "chat" && <CopyMessages copy={copy} />}
            {copy.kind === "chat" && copy.items.length > 0 && <h2>{words.items}</h2>}
            {copy.items.map((item, index) => (copy.kind === "item"
              ? <SharedFrame key={index} id={id} kind={copy.kind} index={index} item={item} revision={copy.revision} />
              : <LaterFrame key={index} id={id} kind={copy.kind} index={index} item={item} revision={copy.revision} />))}
          </>
        )}
      </div>
    </>
  );
}

/** The items of a chat are drawn once they are opened. */
function LaterFrame(props: Parameters<typeof SharedFrame>[0]) {
  const [isOpen, setOpen] = useState(false);
  return (
    <details className="share-later" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary><bdi>{props.item.title || strings.panel.untitled}</bdi> <small>{strings.panel.types[props.item.type]}</small></summary>
      {isOpen && <SharedFrame {...props} />}
    </details>
  );
}
