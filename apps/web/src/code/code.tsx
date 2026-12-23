import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import "../styles/code.css";
import { findColours } from "./colour-queue.ts";
import type { Mark } from "./marks.ts";
import { coloured } from "./pieces.ts";

/** How often a text that is still being written gets new colours, and how much of it. */
const pause = 300;
const mostWhileGrowing = 20_000;
const none: Mark[] = [];

/** The colours found last, and for which text. Without marks no colours could be found, and what grows out of that text is not tried again. */
type Known = { text: string; language: string; marks: Mark[] | null };

/** A text with colours, for inside `<code>`. The text is there at once and the colours follow, also while it is still growing. */
export function Code({ text, language, growing = false }: { text: string; language: string; growing?: boolean }): ReactNode {
  const [known, setKnown] = useState<Known | null>(null);
  const job = useRef<{ text: string; language: string; drop: () => void } | null>(null);
  const lastStart = useRef(-pause);
  const wanted = growing ? text.slice(0, mostWhileGrowing) : text;
  // Colours of the beginning still fit when more was written behind it.
  const fits = known?.language === language && text.startsWith(known.text) ? known : null;
  const isDone = !language || !wanted || (fits !== null && (fits.marks === null || fits.text === wanted));

  useEffect(() => {
    const asked = job.current;
    if (asked && !isDone && asked.language === language) {
      if (asked.text === wanted) return;
      // The beginning of a growing text is still of use, so the next part waits for it.
      if (growing && wanted.startsWith(asked.text)) return;
    }
    asked?.drop();
    job.current = null;
    if (isDone) return;
    const start = (): void => {
      lastStart.current = performance.now();
      const drop = findColours(wanted, language, (marks) => {
        job.current = null;
        setKnown({ text: wanted, language, marks });
      });
      job.current = { text: wanted, language, drop };
    };
    const wait = growing ? lastStart.current + pause - performance.now() : 0;
    if (wait <= 0) return start();
    const timer = setTimeout(start, wait);
    return () => clearTimeout(timer);
  }, [wanted, language, growing, isDone, known]);
  useEffect(() => () => {
    job.current?.drop();
    job.current = null;
  }, []);

  const marks = fits?.marks ?? none;
  return useMemo(() => coloured(text, marks).map((piece, index) => (typeof piece === "string" ? piece : <span key={index} className={`code-${piece.kind}`}>{piece.text}</span>)), [text, marks]);
}
