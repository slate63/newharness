import type { Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { formatFull, formatRate, formatTokens, formatWhen } from "../ui/format.ts";
import { Loading, Notice } from "../ui/parts.tsx";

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
  return (
    <>
      <p className="help">{words.intro}</p>
      {state.rows.length === 0 ? <p className="empty">{words.empty}</p> : (
        <ul className="measures">
          {state.rows.map(({ at, label, usage }, index) => (
            // Rows are only ever added at the end, so the position is a stable key.
            <li key={`${index}-${at}`}>
              <p className="measure-head"><strong>{label}</strong><time dateTime={at} title={formatFull(at)}>{formatWhen(at)}</time></p>
              {usage && (
                <dl>
                  <Fact name={words.prompt} value={formatTokens(usage.promptTokens)} />
                  {usage.cachedTokens !== undefined && <Fact name={words.cached} value={formatTokens(usage.cachedTokens)} />}
                  {usage.promptMs !== undefined && <Fact name={words.readTime} value={words.seconds(formatRate(usage.promptMs / 1000))} />}
                  <Fact name={words.written} value={formatTokens(usage.completionTokens)} />
                  {usage.tokensPerSecond !== undefined && <Fact name={words.speed} value={words.perSecond(formatRate(usage.tokensPerSecond))} />}
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const Fact = ({ name, value }: { name: string; value: string }) => <div><dt>{name}</dt><dd>{value}</dd></div>;
