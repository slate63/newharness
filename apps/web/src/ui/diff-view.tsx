import { memo, useCallback, useMemo, useState } from "react";
import { pieces, useMarks } from "../code/code.tsx";
import { languageOf } from "../code/languages.ts";
import type { Mark } from "../code/marks.ts";
import { strings } from "../strings.ts";
import { type DiffLine, hunksOf, marksByLine, parseDiff, sidesOf } from "./diff.ts";
import { useNear } from "./near.ts";

const signs = { added: "+", removed: "-", same: " ", place: "", note: "" };
/** So many lines get their colours together, when they come near what is seen. */
const linesInPart = 60;

/** A diff that does not rely on colour: every changed line keeps its sign, and the whole can be reached and scrolled by keyboard. The label names the file, also as a question about it. */
export function DiffView({ diff, label }: { diff: string; label: string }) {
  const hunks = useMemo(() => hunksOf(parseDiff(diff)), [diff]);
  const language = languageOf(label.replace(/\?$/, ""));
  return (
    <div className="diff" tabIndex={0} role="region" aria-label={`${strings.agent.diff}: ${label}`}>
      {/* Passages and lines of a fixed text never move, so their position identifies them. */}
      <pre><code>{hunks.map((lines, index) => <Hunk key={index} lines={lines} language={language} />)}</code></pre>
    </div>
  );
}

/** One passage of a diff. It is coloured by itself, because a comment that begins at its end says nothing about the next one. */
const Hunk = memo(function Hunk({ lines, language }: { lines: DiffLine[]; language: string }) {
  const [isNear, setNear] = useState(false);
  const cameNear = useCallback(() => setNear(true), []);
  const sides = useMemo(() => sidesOf(lines), [lines]);
  const parts = useMemo(() => Array.from({ length: Math.ceil(lines.length / linesInPart) }, (_, index) => lines.slice(index * linesInPart, (index + 1) * linesInPart)), [lines]);
  const hasRemoved = useMemo(() => lines.some(({ kind }) => kind === "removed"), [lines]);
  const before = useMarks(isNear && hasRemoved ? sides.before : "", language);
  const after = useMarks(isNear ? sides.after : "", language);
  const marks = useMemo(() => {
    const byLine = before.length + after.length > 0 ? marksByLine(lines, sides, { before, after }) : null;
    return parts.map((_, index) => byLine?.slice(index * linesInPart, (index + 1) * linesInPart) ?? null);
  }, [lines, sides, parts, before, after]);
  return parts.map((part, index) => <Part key={index} lines={part} marks={marks[index] ?? null} onNear={cameNear} />);
});

const Part = memo(function Part({ lines, marks, onNear }: { lines: DiffLine[]; marks: Mark[][] | null; onNear: () => void }) {
  const [ref, isNear] = useNear<HTMLSpanElement>(onNear);
  return <span ref={ref} className="diff-part"><Lines lines={lines} marks={isNear ? marks : null} /></span>;
});

/** Apart from its part, so that colours that nobody sees yet draw nothing anew. */
const Lines = memo(function Lines({ lines, marks }: { lines: DiffLine[]; marks: Mark[][] | null }) {
  return lines.map(({ kind, text, before, after }, index) => (
    <span key={index} className={`diff-line diff-${kind}`}>
      <span className="diff-number" aria-hidden="true">{before ?? ""}</span><span className="diff-number" aria-hidden="true">{after ?? ""}</span><span className="diff-text">{kind === "added" || kind === "removed" ? <span className="diff-sign">{signs[kind]}</span> : signs[kind]}{pieces(text, marks?.[index] ?? [])}{"\n"}</span>
    </span>
  ));
});

export function DiffCount({ added, removed }: { added: number; removed: number }) {
  return <span className="diff-count"><span aria-hidden="true"><span className="count-added">+{added}</span> <span className="count-removed">-{removed}</span></span><span className="visually-hidden">{strings.agent.lines(added, removed)}</span></span>;
}
