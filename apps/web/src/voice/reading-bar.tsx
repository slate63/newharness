import { type RefObject, useEffect, useRef } from "react";
import { stayHere } from "../conversation/use-following.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { Notice } from "../ui/parts.tsx";
import { back, following, goOn, goOnHere, next, pause, player, stop } from "./player.ts";
import { SpeedSelect } from "./voice-settings.tsx";
import "../styles/voice.css";

const words = strings.voice;

/** Stands above the message box while a reply is read, and says there why one cannot be. */
export function ReadingBar({ scroller }: { scroller: RefObject<HTMLElement | null> }) {
  const state = useStore(player, (now) => now.state);
  const problem = useStore(player, (now) => now.problem);
  const canGoOnHere = useStore(player, (now) => now.canGoOnHere);
  // Nothing goes on when the conversation is left, nor when the page itself is.
  useEffect(() => {
    addEventListener("pagehide", stop);
    return () => {
      removeEventListener("pagehide", stop);
      stop();
    };
  }, []);
  return (
    <>
      <div className="reading-problem" role="status">{problem && <Notice tone="warn" action={<IconButton small icon="close" label={strings.close} onClick={stop} />}>{problem} {canGoOnHere && <Button small onClick={goOnHere}>{words.goOnHere}</Button>}</Notice>}</div>
      {state !== "off" && <Bar scroller={scroller} paused={state === "paused"} />}
    </>
  );
}

function Bar({ scroller, paused }: { scroller: RefObject<HTMLElement | null>; paused: boolean }) {
  // The bar goes away with its buttons, so whoever stops it with the keyboard is taken back to where they began.
  const began = useRef<Element | null>(null);
  useEffect(() => { began.current = document.activeElement; }, []);
  useMark(scroller);
  const end = (): void => {
    stop();
    if (began.current instanceof HTMLElement) began.current.focus({ preventScroll: true });
  };
  return (
    <div className="reading-bar" role="group" aria-label={words.reading}>
      <IconButton small icon="skipBack" label={words.back} onClick={back} />
      <IconButton small icon={paused ? "play" : "pause"} label={paused ? words.goOn : words.pause} onClick={paused ? goOn : pause} />
      <IconButton small icon="skipForward" label={words.next} onClick={next} />
      <SpeedSelect />
      <Button small look="quiet" icon="stop" aria-label={words.stopReading} onClick={end}>{words.stop}</Button>
    </div>
  );
}

const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Marks the block that is read and keeps it in view, until the person scrolls. */
function useMark(scroller: RefObject<HTMLElement | null>): void {
  const eventId = useStore(player, (now) => now.eventId);
  const block = useStore(player, (now) => now.block);
  const follows = useStore(following, ({ on }) => on);
  useEffect(() => {
    const element = eventId === null ? null : scroller.current?.querySelector(`[data-event="${CSS.escape(eventId)}"] > .markdown > :nth-child(${block + 1})`);
    if (!element) return;
    element.setAttribute("data-reading", "");
    return () => element.removeAttribute("data-reading");
  }, [scroller, eventId, block]);
  useEffect(() => {
    const element = follows && scroller.current?.querySelector("[data-reading]");
    if (!element) return;
    stayHere(element);
    element.scrollIntoView({ block: "nearest" });
  }, [scroller, eventId, block, follows]);
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const leave = (): void => following.set({ on: false });
    // On the box itself and not on something in it: its scroll bar.
    const onPress = ({ target }: Event): void => { if (target === box) leave(); };
    const onKey = ({ key, target }: KeyboardEvent): void => { if (scrollKeys.has(key) && (key !== " " || target === box)) leave(); };
    box.addEventListener("wheel", leave, { passive: true });
    box.addEventListener("touchmove", leave, { passive: true });
    box.addEventListener("pointerdown", onPress);
    box.addEventListener("keydown", onKey);
    return () => {
      box.removeEventListener("wheel", leave);
      box.removeEventListener("touchmove", leave);
      box.removeEventListener("pointerdown", onPress);
      box.removeEventListener("keydown", onKey);
    };
  }, [scroller]);
}
