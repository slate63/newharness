import { type RefObject, useEffect, useRef, useState } from "react";

/** How far outside of what is seen something counts as near. A browser that does not know it for boxes that scroll by themselves tells of things when they are seen. */
const margin = "600px 0px";
const heard = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | undefined;
const nearness = (): IntersectionObserver => (observer ??= new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) if (isIntersecting) heard.get(target)?.();
}, { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit));

/** Whether an element has ever been near what is seen. Nothing in a part of the page that is closed is. */
export function useNear<E extends Element>(onNear: () => void): [RefObject<E | null>, boolean] {
  const ref = useRef<E>(null);
  const [isNear, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || isNear) return;
    const watching = nearness();
    heard.set(element, () => { setNear(true); onNear(); });
    watching.observe(element);
    return () => watching.unobserve(element);
  }, [isNear, onNear]);
  return [ref, isNear];
}
