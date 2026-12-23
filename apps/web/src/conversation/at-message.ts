import type { ConversationEvent } from "@newharness/protocol";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { route } from "../state/route.ts";
import { createStore, useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { visiblePath } from "./history.ts";
import { stayHere } from "./use-following.ts";

const markedMs = 4000;
/** The visit that has led to its message, or was dismissed. What happens to the chat after that is no longer about the link. */
const arrived = createStore<{ visit: object | null }>({ visit: null });

/**
 * Brings the message that the address names into view and marks it for a moment. `elsewhere` says that it is in another version of the chat, which the
 * page offers to show. Call it after `useFollowing`, which first moves the page to the end.
 */
export function useAtMessage(eventId: string | undefined, { events, head }: { events: ConversationEvent[]; head: string | null }, scroller: RefObject<HTMLElement | null>): { elsewhere: boolean; dismiss: () => void } {
  // Each visit is an object of its own, also when the same link is followed again.
  const visit = useStore(route, (current) => current);
  const [first] = useState(visit);
  const place = useMemo(() => {
    if (eventId === undefined) return "none";
    if (visiblePath(events, head).some((event) => event.id === eventId)) return "here";
    return events.some((event) => event.id === eventId) ? "elsewhere" : "gone";
  }, [eventId, events, head]);
  const open = useStore(arrived, (state) => state.visit) !== visit;
  useEffect(() => {
    if (!open || eventId === undefined || place === "none" || place === "elsewhere") return;
    arrived.set({ visit });
    const element = place === "here" ? scroller.current?.querySelector(`[data-event="${CSS.escape(eventId)}"]`) : null;
    if (!element) return showToast("info", strings.chats.messageGone);
    stayHere(element);
    // A chat that has just been opened begins there. In one that is read already the way is shown, unless the device asks for less motion.
    const glides = visit !== first && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "center", behavior: glides ? "smooth" : "instant" });
    for (const other of scroller.current?.querySelectorAll(".at-message") ?? []) other.classList.remove("at-message");
    element.classList.add("at-message");
    setTimeout(() => element.classList.remove("at-message"), markedMs);
  }, [open, eventId, place, visit, first, scroller]);
  return { elsewhere: open && place === "elsewhere", dismiss: () => arrived.set({ visit }) };
}
