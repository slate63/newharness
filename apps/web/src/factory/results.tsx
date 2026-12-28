import type { CheckResult } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatTiming } from "../ui/format.ts";
import { StateMark } from "../ui/state-mark.tsx";

const words = strings.factory.evidence;

/** How commands went, each with what it wrote at its end. `showsBug`: the name of the result that has to fail, because it shows the bug. */
export function Results({ results, showsBug }: { results: readonly CheckResult[]; showsBug?: string | undefined }) {
  return (
    <ul className="factory-results">
      {results.map(({ name, command, ok, ms, reason, output }, index) => {
        const isExpected = !ok && name === showsBug;
        // The same command can have run twice, and their order is all that tells them apart.
        return (
          <li key={index}>
            <p className="factory-result"><span className="factory-result-name" dir="auto">{name}</span><StateMark shape={ok || isExpected ? "ready" : "failed"} label={ok ? words.passed : isExpected ? words.expected : words.failed} /><span className="help">{formatTiming(ms)}</span></p>
            {reason && !isExpected && <p className="factory-text">{reason}</p>}
            <details><summary>{words.output}</summary><pre className="subject factory-output" tabIndex={0} role="region" aria-label={`${words.output}: ${name}`}><code>{`$ ${command}\n${output || words.noOutput}`}</code></pre></details>
          </li>
        );
      })}
    </ul>
  );
}
