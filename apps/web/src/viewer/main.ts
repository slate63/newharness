import "../styles/base.css";
import "../styles/markdown.css";
import "../styles/code.css";
import "./viewer.css";
import type { Mark } from "../code/marks.ts";
import { colouredNodes } from "../code/nodes.ts";
import { marksInLines } from "../code/pieces.ts";
import { drawDiagram } from "../markdown/draw-diagram.ts";
import { drawMath, hasMath } from "../markdown/math.ts";
import { parseBlocks } from "../markdown/parse.ts";
import { sanitizeDrawing, sanitizeText } from "../markdown/sanitize.ts";
import type { FrameMessage } from "../panel/frame-message.ts";
import { strings } from "../strings.ts";
import { codeLines, readItem, type ViewerItem } from "./item.ts";

/**
 * Draws one side-panel item inside its isolated frame. The frame has no origin, no session and no connections;
 * all it ever says to the page around it is that it is ready, what went wrong, which link was clicked, or how far it was scrolled.
 */
const tell = (message: FrameMessage): void => parent.postMessage(message, "*");

/** The frame may open nothing itself, so the page around it is told and decides. */
function tellLink(event: MouseEvent): void {
  const address = event.target instanceof Element ? event.target.closest("a[href]")?.getAttribute("href") : null;
  if (!address) return;
  event.preventDefault();
  tell({ type: "link", address });
}

/** While somebody writes, the item is drawn anew in another frame, which begins where this one was. */
function keepPlace(): void {
  scrollTo({ top: Number(/^#at=(\d+)$/.exec(location.hash)?.[1] ?? 0), behavior: "instant" });
  addEventListener("scroll", () => tell({ type: "scroll", at: Math.round(scrollY) }), { passive: true });
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
}

/** Scrolls inside its own box, and can be reached by keyboard. */
function scrolling(element: HTMLElement): HTMLElement {
  element.tabIndex = 0;
  return element;
}

/** Code that is on the page without colours, and what puts them in. */
type Uncoloured = { text: string; language: string; fill: (marks: readonly Mark[]) => void };
const uncoloured: Uncoloured[] = [];
/** How much of an item gets colours, and how many milliseconds that may take. This frame may start no worker that could be ended, so it is busy for that long. */
const mostCharacters = 50_000;
const longest = 300;

/** Comes after everything is shown, so whatever happens here, the text is there. */
async function colour(): Promise<void> {
  if (!uncoloured.some(({ language }) => language)) return;
  const { marksOf } = await import("../code/marks.ts");
  let characters = mostCharacters;
  const end = performance.now() + longest;
  for (const { text, language, fill } of uncoloured) {
    const milliseconds = end - performance.now();
    if (characters <= 0 || milliseconds <= 0) return;
    const marks = marksOf(text, language, { characters, milliseconds });
    if (!marks.length) continue;
    fill(marks);
    characters -= text.length;
  }
}

function colourLater(element: HTMLElement, language: string): void {
  const text = element.textContent;
  uncoloured.push({ text, language, fill: (marks) => element.replaceChildren(...colouredNodes(text, marks)) });
}

const plainCode = (text: string): HTMLElement => scrolling(make("pre", "", make("code", "", text)));

function code({ content, language }: ViewerItem): HTMLElement {
  const lines = codeLines(content);
  // The numbers are drawn by the style sheet, so copying the text leaves them out.
  const shown = lines.map((line) => make("span", "line", `${line}\n`));
  const body = make("code", "lines", ...shown);
  uncoloured.push({ text: lines.join("\n"), language, fill: (marks) => marksInLines(lines, marks).forEach((found, index) => { if (found.length) shown[index]?.replaceChildren(...colouredNodes(`${lines[index]}\n`, found)); }) });
  body.style.setProperty("--digits", String(String(lines.length).length));
  return scrolling(make("pre", "numbered", body));
}

async function diagram(source: string, dark: boolean): Promise<HTMLElement> {
  const box = make("div", "diagram", await drawDiagram(source, dark));
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", strings.code.diagram);
  return box;
}

function svg({ content, title }: ViewerItem): HTMLElement {
  const drawing = sanitizeDrawing(content);
  if (!drawing.querySelector("svg")) throw new Error(strings.panel.noDrawing);
  const box = make("div", "drawing", drawing);
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", title || strings.panel.types.svg);
  return box;
}

async function markdown({ content, dark }: ViewerItem): Promise<HTMLElement> {
  const page = make("article", "markdown page");
  for (const block of parseBlocks(content, false)) {
    if (block.type === "html") {
      const text = make("div", "markdown-block", sanitizeText(block.html));
      page.append(text);
      // Code inside lists and quotes. Code that holds other elements was written as HTML and stays as it is.
      for (const nested of text.querySelectorAll<HTMLElement>("pre > code")) if (!nested.childElementCount) colourLater(nested, /^language-(.+)$/.exec(nested.className)?.[1]?.toLowerCase() ?? "");
    }
    else if (block.language === "mermaid") page.append(await diagram(block.text, dark).catch(() => make("figure", "code", make("p", "diagram-wait", strings.code.badDiagram), plainCode(block.text))));
    else {
      const shown = make("code", "", block.text);
      page.append(make("figure", "code", scrolling(make("pre", "", shown))));
      colourLater(shown, block.language);
    }
  }
  for (const table of page.querySelectorAll("table")) {
    const box = scrolling(make("div", "table-box"));
    table.replaceWith(box);
    box.append(table);
  }
  if (hasMath(page)) await drawMath(page, () => true);
  return page;
}

async function show(): Promise<void> {
  const item = readItem(document.getElementById("item")?.textContent ?? "");
  if (!item) return tell({ type: "problem", message: strings.panel.unreadable });
  document.documentElement.dataset["theme"] = item.dark ? "dark" : "light";
  document.title = item.title;
  const target = make("main", "viewer");
  target.addEventListener("click", tellLink);
  document.body.append(target);
  try {
    target.append(item.type === "markdown" ? await markdown(item) : item.type === "code" ? code(item) : item.type === "svg" ? svg(item) : await diagram(item.content, item.dark));
    keepPlace();
    tell({ type: "ready" });
    void colour().catch(() => undefined);
  } catch (error) {
    // The source is always worth showing when the drawing fails.
    target.append(plainCode(item.content));
    tell({ type: "problem", message: item.type === "diagram" ? strings.code.badDiagram : error instanceof Error ? error.message : strings.panel.unreadable });
  }
}
void show();
