import type { CheckResult } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatTiming } from "../ui/format.ts";
import { StateMark } from "../ui/state-mark.tsx";

const words = strings.factory.evidence;

/** How commands went, each with what it wrote at its end. Whether a failure is the one that was wanted is for the server to say. */
export function Results({ results }: { results: readonly CheckResult[] }) {
  return (
    <ul className="factory-results">
      {results.map(({ name, command, ok, ms, reason, output, expected = false }, index) => {
        // The same command can have run twice, and their order is all that tells them apart.
        return (
          <li key={index}>
            <p className="factory-result"><span className="factory-result-name" dir="auto">{name}</span><StateMark shape={ok || expected ? "ready" : "failed"} label={ok ? words.passed : expected ? words.expected : words.failed} /><span className="help">{formatTiming(ms)}</span></p>
            {reason && !expected && <p className="factory-text">{reason}</p>}
            <details><summary>{words.output}</summary><pre className="subject factory-output" tabIndex={0} role="region" aria-label={`${words.output}: ${name}`}><code>{`$ ${command}\n${output || words.noOutput}`}</code></pre></details>
          </li>
        );
      })}
    </ul>
  );
}
