import type { ConnectorCall } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { routeAddress } from "../state/route.ts";
import { strings } from "../strings.ts";
import { formatFull, formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, Loading } from "../ui/parts.tsx";
import type { AddedConnector } from "./form.ts";
import "../styles/services.css";

const words = strings.services.page;
const atOnce = 50;

/** What this person's tools of one MCP server were called for, the newest first. */
export function ConnectionHistory({ connector: { id, lastUsedAt, sharedCredential } }: { connector: AddedConnector }) {
  const [calls, setCalls] = useState<ConnectorCall[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  // Asked for again once it was used again. What was unfolded folds up then.
  useEffect(() => {
    let isOver = false;
    void attempt(async () => {
      const found = await call("connectors.history", { id, limit: atOnce });
      if (isOver) return;
      setCalls(found);
      setHasMore(found.length === atOnce);
    });
    return () => { isOver = true; };
  }, [id, lastUsedAt]);
  const more = async (): Promise<void> => {
    const last = calls?.at(-1);
    const found = last && await attempt(() => call("connectors.history", { id, before: last.at, limit: atOnce }));
    if (!found) return;
    setCalls((shown) => [...(shown ?? []), ...found.filter((each) => !shown?.some((other) => other.id === each.id))]);
    setHasMore(found.length === atOnce);
  };
  return (
    <section aria-label={words.usedFor}>
      <h2 className="group-title">{words.usedFor}</h2>
      <p className="help">{words.onlyYou}{sharedCredential && ` ${words.audited}`}</p>
      {!calls ? <Loading /> : calls.length === 0 ? <p className="empty">{words.notUsed}</p> : <ul className="rows call-rows">{calls.map((each) => <CallRow key={each.id} call={each} />)}</ul>}
      {hasMore && <ActionButton small icon="chevronDown" action={more}>{words.more}</ActionButton>}
    </section>
  );
}

function CallRow({ call: { tool, conversationId, title, at, ok, asked } }: { call: ConnectorCall }) {
  return (
    <li className="row-card call-row">
      <time dateTime={at} title={formatFull(at)}>{formatWhen(at)}</time>
      <code>{tool}</code>
      <span className="call-chat">{conversationId === null ? words.deleted : <a href={routeAddress({ screen: "conversation", id: conversationId })}>{title || strings.menu.untitled}</a>}</span>
      <span className="call-end">{asked && <span className="help">{words.asked}</span>}{ok ? <span>{words.done}</span> : <Badge tone="danger">{words.failed}</Badge>}</span>
    </li>
  );
}
