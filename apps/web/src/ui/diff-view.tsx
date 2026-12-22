import { useMemo } from "react";
import { strings } from "../strings.ts";
import { parseDiff } from "./diff.ts";

const signs = { added: "+", removed: "-", same: " ", place: "", note: "" };

/** A diff that does not rely on colour: every changed line keeps its sign, and the whole can be reached and scrolled by keyboard. */
export function DiffView({ diff, label }: { diff: string; label: string }) {
  const lines = useMemo(() => parseDiff(diff), [diff]);
  return (
    <div className="diff" tabIndex={0} role="region" aria-label={`${strings.agent.diff}: ${label}`}>
      <pre><code>
        {lines.map((line, index) => (
          // Lines of a fixed text never move, so their position identifies them.
          <span key={index} className={`diff-line diff-${line.kind}`}>
            <span className="diff-number" aria-hidden="true">{line.before ?? ""}</span><span className="diff-number" aria-hidden="true">{line.after ?? ""}</span><span className="diff-text">{signs[line.kind]}{line.text}{"\n"}</span>
          </span>
        ))}
      </code></pre>
    </div>
  );
}

export function DiffCount({ added, removed }: { added: number; removed: number }) {
  return <span className="diff-count"><span aria-hidden="true"><span className="count-added">+{added}</span> <span className="count-removed">-{removed}</span></span><span className="visually-hidden">{strings.agent.lines(added, removed)}</span></span>;
}
