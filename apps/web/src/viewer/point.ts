import type { FrameMessage } from "../panel/frame-message.ts";

/**
 * Stands at the beginning of a model's page while a person points at a part of it. It outlines what is under the pointer and says once which part was tapped.
 * It is one file that needs no other, because in some browsers it is the only one that may run there. All is inside a function, so that the page's own script meets no names of ours.
 */
(() => {
  const longest = 4000;
  let chosen: Element | null = null;
  let isDone = false;
  const frame = document.createElement("div");
  const look: Record<string, string> = {
    all: "initial", position: "fixed", "z-index": "2147483647", "pointer-events": "none", "box-sizing": "border-box", border: "2px solid #0b57d0", outline: "2px solid #fff", "border-radius": "3px",
  };
  for (const [name, value] of Object.entries(look)) frame.style.setProperty(name, value, "important");

  const isPart = (element: unknown): element is Element => element instanceof Element && element !== frame && element !== document.documentElement && element !== document.body && !element.closest("head");
  function draw(): void {
    if (!chosen?.isConnected || isDone) return frame.remove();
    const { left, top, width, height } = chosen.getBoundingClientRect();
    for (const [name, value] of Object.entries({ left: left - 3, top: top - 3, width: width + 6, height: height + 6 })) frame.style.setProperty(name, `${value}px`, "important");
    if (!frame.isConnected) document.documentElement.append(frame);
  }
  function say(part: string): void {
    isDone = true;
    draw();
    parent.postMessage({ type: "pointed", part } satisfies FrameMessage, "*");
  }
  /** Its markup, or its words when that is too long. Words that are cut end with a mark, so that nobody takes the beginning for the whole. */
  function partOf(element: Element): string {
    const markup = element.outerHTML;
    if (markup.length <= longest) return markup.toWellFormed();
    const words = (element instanceof HTMLElement ? element.innerText : (element.textContent ?? "")).trim();
    return (words.length <= longest ? words : `${words.slice(0, longest - 1)}…`).toWellFormed();
  }
  /** The next part that can be seen, or the one before. */
  function step(back: boolean): void {
    const all = [...document.body.querySelectorAll("*")].filter((element) => { const { width, height } = element.getBoundingClientRect(); return isPart(element) && width > 0 && height > 0; });
    const at = chosen ? all.indexOf(chosen) : -1;
    chosen = all[back ? Math.max(at - 1, 0) : Math.min(at + 1, all.length - 1)] ?? null;
    chosen?.scrollIntoView({ block: "nearest" });
    draw();
  }

  /** The page hears of none of these, and nothing in it is pressed. A finger can still scroll it. */
  const listen = (type: string, hear?: (event: Event) => void): void => addEventListener(type, (event) => {
    event.stopImmediatePropagation();
    if (!type.startsWith("touch") && !type.startsWith("pointer") && type !== "keydown") event.preventDefault();
    // A page can pretend a tap of its own.
    if (!isDone && event.isTrusted) hear?.(event);
  }, { capture: true, passive: false });
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "auxclick", "dblclick", "submit"]) listen(type);
  listen("pointerover", ({ target }) => { if (isPart(target)) { chosen = target; draw(); } });
  listen("click", ({ target }) => { if (isPart(target)) say(partOf(target)); });
  listen("keydown", (event) => {
    const { key } = event as KeyboardEvent;
    const isStep = key === "ArrowDown" || key === "ArrowUp";
    if (isStep || key === "Enter" || key === " " || key === "Escape") event.preventDefault();
    if (isStep) step(key === "ArrowUp");
    else if (key === "Escape") say("");
    else if ((key === "Enter" || key === " ") && isPart(chosen)) say(partOf(chosen));
  });
  for (const type of ["scroll", "resize"]) addEventListener(type, draw, { capture: true, passive: true });
})();
