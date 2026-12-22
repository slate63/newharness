import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const near = 80;
/** Sent by something in the page that a reader has opened to look at. From then on the page must not move away under them. */
const readingHere = "nh-reading";
export const stayHere = (element: Element): void => void element.dispatchEvent(new Event(readingHere, { bubbles: true }));

/** Keeps the newest text in view while the reader is at the bottom, and leaves the page alone when they have scrolled up. */
export function useFollowing(): { scroller: RefObject<HTMLDivElement | null>; content: RefObject<HTMLDivElement | null>; following: boolean; jump: () => void } {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const wanted = useRef(true);
  const [following, setFollowing] = useState(true);

  const jump = useCallback(() => {
    wanted.current = true;
    setFollowing(true);
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, []);

  useEffect(() => {
    const box = scroller.current;
    const inner = content.current;
    if (!box || !inner) return;
    box.scrollTo({ top: box.scrollHeight });
    let lastTop = box.scrollTop;
    const isAtEnd = (): boolean => box.scrollHeight - box.scrollTop - box.clientHeight < near;
    const onScroll = (): void => {
      const atEnd = isAtEnd();
      // Growing text also moves the end away; only a move upwards means the reader left.
      if (atEnd) wanted.current = true;
      else if (box.scrollTop < lastTop) wanted.current = false;
      lastTop = box.scrollTop;
      setFollowing(wanted.current);
    };
    const observer = new ResizeObserver(() => requestAnimationFrame(() => {
      if (wanted.current) box.scrollTo({ top: box.scrollHeight });
      else setFollowing(isAtEnd());
    }));
    const onReading = (): void => { wanted.current = false; };
    box.addEventListener(readingHere, onReading);
    observer.observe(inner);
    observer.observe(box);
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      box.removeEventListener(readingHere, onReading);
      box.removeEventListener("scroll", onScroll);
    };
  }, []);
  return { scroller, content, following, jump };
}
