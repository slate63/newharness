import { type ReactNode, useEffect, useMemo, useReducer, useState } from "react";
import "../styles/code.css";
import { Colouring } from "./colouring.ts";
import { coloured } from "./pieces.ts";

/** A text with colours, for inside `<code>`. The text is there at once and the colours follow, also while it is still growing. */
export function Code({ text, language, growing = false }: { text: string; language: string; growing?: boolean }): ReactNode {
  const [answers, changed] = useReducer((count: number) => count + 1, 0);
  const [colouring] = useState(() => new Colouring(changed));
  // After every answer too: a growing text has gone on in the meantime.
  useEffect(() => colouring.want(text, language, growing), [colouring, text, language, growing, answers]);
  useEffect(() => () => colouring.stop(), [colouring]);
  const marks = colouring.marks(text, language);
  return useMemo(() => coloured(text, marks).map((piece, index) => (typeof piece === "string" ? piece : <span key={index} className={`code-${piece.kind}`}>{piece.text}</span>)), [text, marks]);
}
