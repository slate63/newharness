import type { FrameMessage } from "../panel/frame-message.ts";
import { strings } from "../strings.ts";

/** Marks whole blocks of a document or of slides, and tells the page around the frame where they stand in the text. */

type Place = { from: number; to: number };
/** Where each drawn block stands in the text. It is kept here and not in the page, where the text of an item could pretend another place. */
const places = new Map<Element, Place>();
/** `drawn` holds one element for each block, in their order. */
export function keepPlaces(drawn: readonly HTMLElement[], blocks: readonly Place[]): void {
  if (drawn.length === blocks.length) drawn.forEach((element, index) => places.set(element, blocks[index]!));
}

/** Whether a selection holds words of an element. After three clicks it ends at the beginning of the next one, which is not meant. */
function hasWordsIn(selected: Range, element: Element): boolean {
  if (!selected.intersectsNode(element)) return false;
  const inside = document.createRange();
  inside.selectNodeContents(element);
  if (selected.compareBoundaryPoints(Range.START_TO_START, inside) > 0) inside.setStart(selected.startContainer, selected.startOffset);
  if (selected.compareBoundaryPoints(Range.END_TO_END, inside) < 0) inside.setEnd(selected.endContainer, selected.endOffset);
  return inside.toString().trim() !== "";
}

const mostNamed = 60;
/**
 * Selecting text marks the blocks it touches. With `isPointing` a tap marks one too, and each has a button for the keyboard and for screen readers.
 * With Shift everything from the last one on is marked.
 */
export function startMarking(page: HTMLElement, isPointing: boolean, tell: (message: FrameMessage) => void): void {
  const blocks = [...places.keys()].filter((element) => page.contains(element));
  const buttons = new Map<Element, HTMLButtonElement>();
  let marked: Element[] = [];
  let last: Element | null = null;

  const mark = (next: Element[]): void => {
    if (next.length === marked.length && next.every((element, index) => element === marked[index])) return;
    marked = next;
    for (const element of blocks) {
      const isMarked = marked.includes(element);
      element.classList.toggle("block-marked", isMarked);
      buttons.get(element)?.setAttribute("aria-pressed", String(isMarked));
    }
    const at = marked.map((element) => places.get(element)!);
    tell(at.length ? { type: "marked", from: Math.min(...at.map(({ from }) => from)), to: Math.max(...at.map(({ to }) => to)) } : { type: "marked", from: 0, to: 0 });
  };
  /** All from one to the other, whichever comes first. */
  const between = (one: Element, other: Element): Element[] => {
    const [first, end] = [blocks.indexOf(one), blocks.indexOf(other)].sort((a, b) => a - b);
    return blocks.slice(first, end! + 1);
  };
  const isSelecting = (): boolean => getSelection()?.isCollapsed === false;

  document.addEventListener("selectionchange", () => {
    const selection = getSelection();
    // Without a selection nothing changes yet: a tap on the button beside this frame can take it away as well.
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const selected = selection.getRangeAt(0);
    const touched = blocks.filter((element) => hasWordsIn(selected, element));
    last = touched[0] ?? null;
    mark(touched.length ? between(touched[0]!, touched.at(-1)!) : []);
  });
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    getSelection()?.removeAllRanges();
    // While pointing, this ends it, whether or not something is marked.
    if (isPointing && marked.length === 0) tell({ type: "marked", from: 0, to: 0 });
    mark([]);
  });
  if (!isPointing) {
    page.addEventListener("click", () => { if (!isSelecting()) mark([]); });
    return;
  }

  page.classList.add("choosing");
  for (const element of blocks) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "choose visually-hidden";
    button.textContent = strings.items.marking.choose((element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, mostNamed));
    button.setAttribute("aria-pressed", "false");
    element.append(button);
    buttons.set(element, button);
  }
  // Firefox does not say with a button that is pressed by the keyboard whether Shift is held.
  let isShift = false;
  for (const type of ["keydown", "keyup"] as const) addEventListener(type, ({ shiftKey }) => { isShift = shiftKey; }, { capture: true });
  addEventListener("blur", () => { isShift = false; });
  // Before anything else hears of it, so that no link is followed and nothing folds.
  page.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    let element = event.target instanceof Element ? event.target : null;
    while (element && !places.has(element)) element = element.parentElement;
    const goesOn = event.shiftKey || isShift;
    if (!element || (isSelecting() && !goesOn)) return;
    if (!goesOn || !last) last = element;
    mark(between(last, element));
  }, { capture: true });
}
