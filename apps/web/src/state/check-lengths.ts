import { useEffect } from "react";
import { call } from "./calls.ts";
import { link } from "./session.ts";
import { useStore } from "./store.ts";

/** A model is mostly loaded in another window, or on another computer, so while its length is not known it is asked for this often. */
const every = 20_000;

/**
 * Has the server ask the model program how much its models take: now, whenever the person comes back to this page, and every so often
 * while the answer is `missing`. The answer arrives like any other change.
 */
export function useLengthCheck(connectionId: string | null | undefined, model: string | undefined, missing: boolean): void {
  const online = useStore(link, ({ status }) => status === "open");
  useEffect(() => {
    if (!connectionId || !online) return undefined;
    // What is on the page stays if this fails, so there is nothing to say.
    const ask = (): void => { if (document.visibilityState === "visible") call("models.checkLengths", { id: connectionId, ...(model !== undefined && { model }) }).catch(() => undefined); };
    ask();
    addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    const timer = missing ? setInterval(ask, every) : undefined;
    return () => { removeEventListener("focus", ask); document.removeEventListener("visibilitychange", ask); clearInterval(timer); };
  }, [connectionId, model, missing, online]);
}
