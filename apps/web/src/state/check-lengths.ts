import { useEffect } from "react";
import { call } from "./calls.ts";
import { link } from "./session.ts";
import { useStore } from "./store.ts";

/** A model is mostly loaded in another window, or on another computer, so while its length is not known it is asked for again after these pauses. */
const pauses = [20_000, 60_000, 300_000];

/** Asks at each start, then again after longer and longer pauses for as long as the answer is that there may be more to learn. */
export function keepAsking(ask: () => Promise<boolean>): { start: () => void; end: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let step = 0;
  let asking = false;
  let ended = false;
  const next = async (): Promise<void> => {
    clearTimeout(timer);
    if (asking) return;
    asking = true;
    const again = await ask();
    asking = false;
    if (again && !ended) timer = setTimeout(() => void next(), pauses[Math.min(step++, pauses.length - 1)]);
  };
  return { start: () => { step = 0; void next(); }, end: () => { ended = true; clearTimeout(timer); } };
}

/**
 * Has the server ask the model program how much its models take: now, whenever the person comes back to this page, and less and less often
 * while the answer is `missing` and the program may still give it. The answer arrives like any other change.
 */
export function useLengthCheck(connectionId: string | null | undefined, model: string | undefined, missing: boolean): void {
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!connectionId || !online) return undefined;
    // What is on the page stays if this fails, so there is nothing to say. A hidden page asks nothing until it is seen again.
    const { start, end } = keepAsking(async () => document.visibilityState === "visible"
      && call("models.checkLengths", { id: connectionId, ...(model !== undefined && { model }) }).then(({ statesNothing }) => missing && !statesNothing, () => missing));
    start();
    addEventListener("focus", start);
    document.addEventListener("visibilitychange", start);
    return () => { removeEventListener("focus", start); document.removeEventListener("visibilitychange", start); end(); };
  }, [connectionId, model, missing, online]);
}
