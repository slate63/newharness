import type { Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { formatFull, formatRate, formatWhen } from "../ui/format.ts";
import { Loading, Notice } from "../ui/parts.tsx";
import { Fact, Facts } from "./reply-facts.tsx";
import { totalsOf } from "./reply-stats.ts";

const words = strings.performance;

/** `version` changes when there is something new to measure. */
export function Performance({ id, version }: { id: string; version: string }) {
  const [state, setState] = useState<{ rows: Result<"conversations.performance"> | null; problem: string | null }>({ rows: null, problem: null });
  useEffect(() => {
    let wanted = true;
    call("conversations.performance", { id }).then((rows) => wanted && setState({ rows, problem: null }), (error: unknown) => wanted && setState({ rows: null, problem: explain(error) }));
    return () => {
      wanted = false;
    };
  }, [id, version]);
  if (state.problem) return <Notice tone="error">{state.problem}</Notice>;
  if (!state.rows) return <Loading />;
  const measured = state.rows.filter(({ usage, times }) => usage || times);
  return (
    <>
      <p className="help">{words.intro}</p>
      {state.rows.length === 0 ? <p className="empty">{words.empty}</p> : (
        <ul className="measures">
          {measured.length > 1 && <li><p className="measure-head"><strong>{words.whole}</strong></p><dl><Fact name={words.requests} value={String(measured.length)} /><Facts of={totalsOf(measured)} /></dl></li>}
          {state.rows.map(({ at, label, usage, times }, index) => (
            // Rows are only ever added at the end, so the position is a stable key.
            <li key={`${index}-${at}`}>
              <p className="measure-head"><strong>{label}</strong><time dateTime={at} title={formatFull(at)}>{formatWhen(at)}</time></p>
              {(usage || times) && (
                <dl>
                  <Facts of={totalsOf([{ at, usage, times }])} />
                  {usage?.promptMs !== undefined && <Fact name={words.readTime} value={words.seconds(formatRate(usage.promptMs / 1000))} />}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
