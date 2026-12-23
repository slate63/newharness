import { type ReactNode, useEffect, useMemo, useReducer, useState } from "react";
import "../styles/code.css";
import { Colouring } from "./colouring.ts";
import type { Mark } from "./marks.ts";
import { coloured } from "./pieces.ts";

/** Where a text has which colour. There are none at first, and they follow, also while the text is still growing. */
export function useMarks(text: string, language: string, growing = false): readonly Mark[] {
  const [answers, changed] = useReducer((count: number) => count + 1, 0);
  const [colouring] = useState(() => new Colouring(changed));
  // After every answer too: a growing text has gone on in the meantime.
  useEffect(() => colouring.want(text, language, growing), [colouring, text, language, growing, answers]);
  useEffect(() => () => colouring.stop(), [colouring]);
  return colouring.marks(text, language);
}

/** A text cut into its colours. */
export const pieces = (text: string, marks: readonly Mark[]): ReactNode[] =>
  coloured(text, marks).map((piece, index) => (typeof piece === "string" ? piece : <span key={index} className={`code-${piece.kind}`}>{piece.text}</span>));

/** A text with colours, for inside `<code>`. The text is there at once and the colours follow, also while it is still growing. */
export function Code({ text, language, growing = false }: { text: string; language: string; growing?: boolean }): ReactNode {
  const marks = useMarks(text, language, growing);
  return useMemo(() => pieces(text, marks), [text, marks]);
}
