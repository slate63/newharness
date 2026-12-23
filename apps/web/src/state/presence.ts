import { route } from "./route.ts";
import { client } from "./session.ts";

/** Without a key, pointer, wheel or touch for this long, nobody is at the page. */
const useLasts = 180_000;
/** Going from one window to another passes through moments without a focus. Only what lasts is told. */
const settles = 150;

let usedAt = Number.NEGATIVE_INFINITY;
let wasLooking = false;
/** What the server was told last, or undefined when it has to be told again. */
let told: string | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;
let later: ReturnType<typeof setTimeout> | undefined;

function check(): void {
  clearTimeout(soon);
  clearTimeout(later);
  soon = undefined;
  const left = usedAt + useLasts - Date.now();
  wasLooking = document.visibilityState === "visible" && document.hasFocus() && left > 0;
  if (wasLooking) later = setTimeout(check, left);
  const shown = route.get();
  const answer = { looking: wasLooking, conversationId: shown.screen === "conversation" ? shown.id : null };
  const key = JSON.stringify(answer);
  if (key === told) return;
  told = key;
  // Nobody asked for this, so a failure is not shown. After a new connection it is told again anyway.
  client.request("presence.set", answer).catch(() => { if (told === key) told = undefined; });
}
const checkSoon = (): void => { soon ??= setTimeout(check, settles); };

/** Someone did something with this page. */
export function pageUsed(): void {
  usedAt = Date.now();
  if (!wasLooking) checkSoon();
}
/** Whoever turns to a page used it, though the key or click that did so went to the browser. The same goes for a click into a frame, which only takes the focus from the page. */
function turned(): void {
  if (document.hasFocus()) usedAt = Date.now();
  checkSoon();
}

/** Tells the server whether someone uses this page and which conversation it shows. For a new connection, which knows nothing yet. */
export function reportPresence(): void {
  told = undefined;
  check();
}

const uses = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"];
/** Follows the page and tells the server of every change. Returns what ends it. */
export function watchPresence(): () => void {
  if (document.hasFocus()) usedAt = Date.now();
  for (const kind of uses) window.addEventListener(kind, pageUsed, { capture: true, passive: true });
  for (const kind of ["focus", "blur"]) window.addEventListener(kind, turned);
  document.addEventListener("visibilitychange", turned);
  const unfollow = route.subscribe(checkSoon);
  return () => {
    for (const kind of uses) window.removeEventListener(kind, pageUsed, { capture: true });
    for (const kind of ["focus", "blur"]) window.removeEventListener(kind, turned);
    document.removeEventListener("visibilitychange", turned);
    unfollow();
    clearTimeout(soon);
    clearTimeout(later);
    soon = undefined;
  };
}
