import { paperFor } from "../panel/paper.ts";
import { sanitizePage } from "../markdown/sanitize.ts";
import { strings } from "../strings.ts";
import { make } from "./draw.ts";
import type { ViewerItem } from "./item.ts";
import { fitNow } from "./slides.ts";

/** Prints an item from a tab of its own, which is how it becomes a PDF. The tab has the rules of the frame, and may open the print window besides. */

/** In millimetres. Turned paper is named by its size, because Safari does not know the word for it. */
type Paper = readonly [width: number, height: number];
const papers: Record<ReturnType<typeof paperFor>, Paper> = { a4: [210, 297], letter: [215.9, 279.4] };
/** 16:9, as wide as other programs make a slide. */
const slidePaper: Paper = [338.7, 190.5];
const margin = 16;
/** How far the letters of a table get smaller before its words are broken. */
const smallest = 0.4;

/** First in the page, so that the styles of a page can say something else. */
function setPaper([width, height]: Paper, border = margin): void {
  const style = document.getElementById("paper") ?? document.createElement("style");
  style.id = "paper";
  // Only Chromium draws the numbers. It then leaves out a line of its own, which would name the address of this tab. Slides have numbers already.
  const number = border > 0 ? '@bottom-center { content: counter(page) " / " counter(pages); font: 9pt system-ui, sans-serif; color: #5c5c5c; }' : "";
  style.textContent = `@page { size: ${width}mm ${height}mm; margin: ${border}mm; ${number} } :root { -webkit-print-color-adjust: exact; print-color-adjust: exact; }`;
  document.head.prepend(style);
}

function copyAttributes(from: Element | null, to: Element): void {
  for (const { name, value } of from?.attributes ?? []) to.setAttribute(name, value);
}

/** Puts what is left of a page in place of this one, so that its own styles find `html` and `body`, and none of the app's are there. */
export function showPage(content: string): void {
  const page = sanitizePage(content), body = page.querySelector("body");
  for (const own of document.querySelectorAll('link[rel="stylesheet"]')) own.remove();
  document.documentElement.removeAttribute("data-theme");
  copyAttributes(page.firstElementChild, document.documentElement);
  copyAttributes(body, document.body);
  document.head.append(...page.querySelector("head")?.childNodes ?? []);
  document.body.replaceChildren(...body?.childNodes ?? []);
}

/** What scrolls on a screen would be cut off on paper, so it gets smaller, and in the end its words are broken. */
function fitWidth(element: HTMLElement, room: number): void {
  const size = Number.parseFloat(getComputedStyle(element).fontSize) / Number.parseFloat(getComputedStyle(element.parentElement ?? element).fontSize);
  /** 1 when it fits. Everything in it is measured by its letters. A little less leaves room for lines, which do not get thinner. */
  const partThatFits = (): number => {
    const width = Math.max(element.offsetWidth, element.scrollWidth);
    return width <= room ? 1 : room * 0.97 / width;
  };
  const part = partThatFits();
  if (part === 1) return;
  element.style.fontSize = `${size * Math.max(part, smallest)}em`;
  if (part >= smallest) return;
  element.classList.add("print-tight");
  element.style.fontSize = `${size * smallest * partThatFits()}em`;
}

/** Fits everything to the paper. It is measured at the width of the paper, whatever the window has. */
function fitPaper({ type }: ViewerItem, target: HTMLElement): void {
  const upright = papers[paperFor(navigator.language)];
  let paper = type === "slides" ? slidePaper : upright;
  const border = type === "slides" ? 0 : margin;
  const setWidth = (): void => { target.style.width = `${paper[0] - 2 * border}mm`; };
  target.classList.add("print-measure");
  setWidth();
  if (type === "sheet") {
    target.classList.add("print-natural");
    if ([...target.querySelectorAll("table")].some((table) => table.offsetWidth > target.clientWidth)) paper = [upright[1], upright[0]];
    target.classList.remove("print-natural");
    setWidth();
  }
  for (const wide of target.querySelectorAll<HTMLElement>("table, .nh-math-block")) fitWidth(wide, wide.parentElement?.clientWidth ?? target.clientWidth);
  if (type === "slides") fitNow(target);
  target.classList.remove("print-measure");
  target.style.removeProperty("width");
  setPaper(paper, border);
}

const barStyle = `
  :host { all: initial !important; position: fixed !important; inset: auto 0 0 0 !important; z-index: 2147483647 !important; display: flex !important; justify-content: center !important; pointer-events: none !important; }
  div { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; box-sizing: border-box; max-width: calc(100vw - 2rem); margin: 0 1rem calc(1rem + env(safe-area-inset-bottom, 0px)); padding: 0.75rem 1rem; border: 1px solid #7e7e7e; border-radius: 8px; background: #fff; color: #171717; font: 15px/1.4 system-ui, sans-serif; box-shadow: 0 8px 28px rgb(0 0 0 / 16%); pointer-events: auto; }
  p { flex: 1 1 14rem; margin: 0; }
  button { min-height: 2.5rem; padding: 0 1.25rem; border: 0; border-radius: 6px; background: #171717; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:focus-visible { outline: 2px solid #171717; outline-offset: 2px; }
  @media print { :host { display: none !important; } }`;

/** Stands outside the body and has its own styles, so that a page can neither change it nor be changed by it. */
function addBar(): void {
  const { action, help } = strings.items.print;
  const button = make("button", "", action);
  button.type = "button";
  button.addEventListener("click", () => print());
  const bar = document.createElement("div");
  bar.attachShadow({ mode: "open" }).append(make("style", "", barStyle), make("div", "", make("p", "", help), button));
  document.documentElement.append(bar);
}

async function lettersAndPictures(): Promise<void> {
  // Only what was laid out asks for its letters.
  void document.documentElement.offsetHeight;
  await Promise.all([document.fonts.ready, ...[...document.images].map((image) => image.decode().catch(() => undefined))]);
}

/** Opens the print window once, when everything is there. `target` is missing for a page, which keeps its own measures. */
export async function printItem(item: ViewerItem, target?: HTMLElement): Promise<void> {
  // Nobody can open these on paper, and links lead nowhere from here.
  for (const closed of document.querySelectorAll("details")) closed.open = true;
  document.addEventListener("click", (event) => { if (event.target instanceof Element && event.target.closest("a")) event.preventDefault(); });
  target?.classList.add("print");
  await lettersAndPictures();
  if (target) fitPaper(item, target);
  else setPaper(papers[paperFor(navigator.language)]);
  addBar();
  // A tab that was opened behind this one waits until somebody looks at it.
  if (document.hidden) await new Promise((resolve) => { document.addEventListener("visibilitychange", resolve, { once: true }); });
  print();
}
