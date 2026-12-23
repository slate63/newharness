import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Block, parseBlocks } from "./parse.ts";
import { restAfter } from "./rest.ts";

/** The blocks of a text. A growing text is read anew each time something is added, but one that takes long to draw only now and then. */
export function useBlocks(text: string, streaming: boolean): Block[] {
  const [reached, setReached] = useState(text);
  const goesOn = text.startsWith(reached);
  // Another text has begun, which grows from here.
  if (!goesOn) setReached(text);
  // A finished text is shown whole.
  const drawn = streaming && goesOn ? reached : text;
  const blocks = useMemo(() => parseBlocks(drawn, streaming), [drawn, streaming]);
  const began = useRef<number | null>(null), rested = useRef(0);
  // The blocks are in the page by now, so what that took counts too.
  useLayoutEffect(() => {
    const now = performance.now();
    if (began.current !== null) rested.current = now + restAfter(now - began.current);
    began.current = null;
  }, [blocks]);
  useLayoutEffect(() => {
    if (!streaming || drawn === text) return;
    const goOn = (): void => {
      began.current = performance.now();
      setReached(text);
    };
    const wait = rested.current - performance.now();
    if (wait <= 0) return goOn();
    const timer = setTimeout(goOn, wait);
    return () => clearTimeout(timer);
  }, [text, streaming, drawn]);
  return blocks;
}
