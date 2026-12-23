import { memo, useCallback, useMemo, useState } from "react";
import { pieces, useMarks } from "../code/code.tsx";
import { languageOf } from "../code/languages.ts";
import type { Mark } from "../code/marks.ts";
import { LineNumber, LinePicker } from "../comments/comment-box.tsx";
import { strings } from "../strings.ts";
import { type DiffLine, hunksOf, linesPicked, marksByLine, parseDiff, sidesOf } from "./diff.ts";
import { useNear } from "./near.ts";

const signs = { added: "+", removed: "-", same: " ", place: "", note: "" };
/** So many lines get their colours together, when they come near what is seen. */
const linesInPart = 60;

/** A diff that does not rely on colour: every changed line keeps its sign, and the whole can be reached and scrolled by keyboard. The label names the file, also as a question about it. With `onPick`, lines can be chosen by their numbers. */
export function DiffView({ diff, label, onPick }: { diff: string; label: string; onPick?: (picked: ReturnType<typeof linesPicked>) => void }) {
  const { lines, hunks, numbered } = useMemo(() => {
    const all = parseDiff(diff);
    let next = 0;
    return { lines: all, hunks: hunksOf(all).map((each) => ({ lines: each, from: (next += each.length) - each.length })), numbered: all.flatMap(({ before, after }, index) => (before ?? after) === null ? [] : [index]) };
  }, [diff]);
  const language = languageOf(label.replace(/\?$/, ""));
  // Passages and lines of a fixed text never move, so their position identifies them. It is also what tells lines apart that have the same number on two sides.
  const text = <pre><code>{hunks.map((hunk, index) => <Hunk key={index} lines={hunk.lines} from={onPick ? hunk.from : null} language={language} />)}</code></pre>;
  return (
    <div className="diff" tabIndex={0} role="region" aria-label={`${strings.agent.diff}: ${label}`}>
      {onPick ? <LinePicker lines={numbered} onPick={(from, to) => onPick(linesPicked(lines, from, to))}>{text}</LinePicker> : text}
    </div>
  );
}

/** One passage of a diff. `from` is its place in the whole, or null where lines cannot be chosen. It is coloured by itself, because a comment that begins at its end says nothing about the next one. */
const Hunk = memo(function Hunk({ lines, from, language }: { lines: DiffLine[]; from: number | null; language: string }) {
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
  return parts.map((part, index) => <Part key={index} lines={part} from={from === null ? null : from + index * linesInPart} marks={marks[index] ?? null} onNear={cameNear} />);
});

const Part = memo(function Part({ lines, from, marks, onNear }: { lines: DiffLine[]; from: number | null; marks: Mark[][] | null; onNear: () => void }) {
  const [ref, isNear] = useNear<HTMLSpanElement>(onNear);
  return <span ref={ref} className="diff-part"><Lines lines={lines} from={isNear ? from : null} marks={isNear ? marks : null} /></span>;
});

/** Apart from its part, so that colours that nobody sees yet draw nothing anew. */
const Lines = memo(function Lines({ lines, from, marks }: { lines: DiffLine[]; from: number | null; marks: Mark[][] | null }) {
  return lines.map(({ kind, text, before, after }, index) => (
    <span key={index} className={`diff-line diff-${kind}`}>
      <Numbers before={before} after={after} place={from === null ? null : from + index} /><span className="diff-text">{kind === "added" || kind === "removed" ? <span className="diff-sign">{signs[kind]}</span> : signs[kind]}{pieces(text, marks?.[index] ?? [])}{"\n"}</span>
    </span>
  ));
});

function Numbers({ before, after, place }: { before: number | null; after: number | null; place: number | null }) {
  const shown = <><span className="diff-number" aria-hidden="true">{before ?? ""}</span><span className="diff-number" aria-hidden="true">{after ?? ""}</span></>;
  const number = after ?? before;
  if (place === null || number === null) return shown;
  return <LineNumber line={place} label={after === null ? strings.comments.removedLine(number) : strings.comments.line(number)}>{shown}</LineNumber>;
}

export function DiffCount({ added, removed }: { added: number; removed: number }) {
  return <span className="diff-count"><span aria-hidden="true"><span className="count-added">+{added}</span> <span className="count-removed">-{removed}</span></span><span className="visually-hidden">{strings.agent.lines(added, removed)}</span></span>;
}
