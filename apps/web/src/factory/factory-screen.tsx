import type { FactoryLine, WorkOrder } from "@newharness/protocol";
import { useId, useState, type ReactNode } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { factory } from "../state/factory.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { formatAgo } from "../ui/format.ts";
import { Badge, Loading, Notice } from "../ui/parts.tsx";
import { StateMark } from "../ui/state-mark.tsx";
import { groupOrders } from "./groups.ts";
import { LineDialog } from "./line-dialog.tsx";
import { NewOrderDialog } from "./new-order-dialog.tsx";
import { standOf, tryingChecks } from "./order-words.ts";
import "../styles/factory.css";

const words = strings.factory;
const groupNames = ["needsYou", "working", "waiting", "done"] as const;

/** The board: every line with its work orders, those that need the person first. */
export function FactoryScreen() {
  const { lines, orders } = useStore(factory);
  /** The line whose settings are open, or `new`. */
  const [settings, setSettings] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const hasLines = (lines?.length ?? 0) > 0;
  return (
    <>
      <ScreenHead title={words.title}>
        {hasLines && <Button look="primary" small icon="plus" needsServer onClick={() => setCreating(true)}>{words.newOrder}</Button>}
      </ScreenHead>
      <div className="screen-body factory">
        {!lines || !orders ? <Loading /> : (
          <>
            {!hasLines && <><p>{words.lead}</p><p className="empty">{words.none}</p></>}
            {lines.map((line) => <Line key={line.id} line={line} orders={orders.filter(({ lineId }) => lineId === line.id)} onSettings={() => setSettings(line.id)} />)}
            <p><Button look={hasLines ? "plain" : "primary"} small={hasLines} icon="plus" needsServer onClick={() => setSettings("new")}>{hasLines ? words.add : words.addFirst}</Button></p>
          </>
        )}
      </div>
      {settings !== null && <LineDialog id={settings === "new" ? null : settings} onClose={() => setSettings(null)} />}
      {creating && <NewOrderDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function Line({ line, orders, onSettings }: { line: FactoryLine; orders: WorkOrder[]; onSettings: () => void }) {
  const id = useId();
  const { name, base, on, problem, tried } = line;
  const isTrying = useWorkspace(line.workspaceId)?.busy === tryingChecks;
  const groups = groupOrders(orders);
  // It speaks for the others of the line, too.
  const why = groups.waiting.find(({ asks }) => asks !== null)?.asks?.text;
  return (
    <section className="factory-line" aria-labelledby={id}>
      <div className="factory-line-head">
        <div>
          <h2 id={id}><bdi>{name}</bdi> <Badge>{words.experimental}</Badge></h2>
          <p className="facts"><StateMark shape={isTrying ? "busy" : on ? "ready" : "off"} label={isTrying ? words.states.trying : on ? words.states.on : words.states.off} /><bdi>{words.branch(base)}</bdi></p>
        </div>
        <Button small icon="settings" aria-label={words.settingsOf(name)} onClick={onSettings}>{words.lineSettings}</Button>
      </div>
      {!on && !isTrying && <Notice tone="warn">{problem ? <>{problem} </> : null}{tried?.ok ? words.offReady : words.offNeedsTry}</Notice>}
      {orders.length === 0 || groupNames.every((each) => groups[each].length === 0) ? <p className="empty">{words.noOrders}</p> : groupNames.map((each) => groups[each].length > 0 && (
        <Group key={each} title={words.groups[each]} count={groups[each].length}>
          {each === "waiting" && why && <Notice tone="warn">{why}</Notice>}
          <ul className="rows">{groups[each].map((one) => <Row key={one.id} order={one} isWorking={each === "working"} />)}</ul>
        </Group>
      ))}
    </section>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id}><h3 id={id} className="group-title">{title} <span className="help">{count}</span></h3>{children}</section>;
}

function Row({ order, isWorking }: { order: WorkOrder; isWorking: boolean }) {
  const { id, number, title, state, asks, reason, createdAt, changedAt } = order;
  // What an order at work says of its last try is on its own page.
  const why = state === "stopped" || state === "turned-down" ? reason : state === "waiting" ? "" : (asks?.text ?? "");
  return (
    <li className="row-card">
      <div className="row-main">
        <h4><a href={routeAddress({ screen: "order", id })} dir="auto">{words.name(number, title)}</a></h4>
        {/* An order at work is written down anew each minute, so that says nothing. */}
        <p className="facts"><span className="factory-stand">{standOf(order)}</span><span>{isWorking ? words.since(formatAgo(createdAt)) : formatAgo(changedAt)}</span></p>
        {why && <p className="factory-why">{why}</p>}
      </div>
    </li>
  );
}
