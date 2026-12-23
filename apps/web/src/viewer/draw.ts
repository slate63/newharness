import { blocksOf, type Work } from "@newharness/documents";
import type { Mark } from "../code/marks.ts";
import { colouredNodes } from "../code/nodes.ts";
import { marksInLines } from "../code/pieces.ts";
import { drawDiagram } from "../markdown/draw-diagram.ts";
import { drawMath, hasMath } from "../markdown/math.ts";
import { type Block, parseBlocks } from "../markdown/parse.ts";
import { sanitizeDrawing, sanitizeText } from "../markdown/sanitize.ts";
import { strings } from "../strings.ts";
import { keepPlaces } from "./marking.ts";
import { codeLines, type ViewerItem } from "./item.ts";

/** What the kinds of items share for being drawn. An item's text gets into the page as text, or through the sanitiser. */

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
}

/** Scrolls inside its own box, and can be reached by keyboard. */
export function scrolling(element: HTMLElement): HTMLElement {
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
export async function colour(): Promise<void> {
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

export const plainCode = (text: string): HTMLElement => scrolling(make("pre", "", make("code", "", text)));

export function code({ content, language }: ViewerItem): HTMLElement {
  const lines = codeLines(content);
  // The numbers are drawn by the style sheet, so copying the text leaves them out.
  const shown = lines.map((line) => make("span", "line", `${line}\n`));
  const body = make("code", "lines", ...shown);
  uncoloured.push({ text: lines.join("\n"), language, fill: (marks) => marksInLines(lines, marks).forEach((found, index) => { if (found.length) shown[index]?.replaceChildren(...colouredNodes(`${lines[index]}\n`, found)); }) });
  body.style.setProperty("--digits", String(String(lines.length).length));
  return scrolling(make("pre", "numbered", body));
}

export async function diagram(source: string, dark: boolean): Promise<HTMLElement> {
  const box = make("div", "diagram", await drawDiagram(source, dark));
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", strings.code.diagram);
  return box;
}

export function svg({ content, title }: ViewerItem): HTMLElement {
  const drawing = sanitizeDrawing(content);
  if (!drawing.querySelector("svg")) throw new Error(strings.panel.noDrawing);
  const box = make("div", "drawing", drawing);
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", title || strings.panel.types.svg);
  return box;
}

async function drawBlock(block: Block, dark: boolean): Promise<HTMLElement> {
  if (block.type === "html") {
    const text = make("div", "markdown-block", sanitizeText(block.html));
    // Code inside lists and quotes. Code that holds other elements was written as HTML and stays as it is.
    for (const nested of text.querySelectorAll<HTMLElement>("pre > code")) if (!nested.childElementCount) colourLater(nested, /^language-(.+)$/.exec(nested.className)?.[1]?.toLowerCase() ?? "");
    return text;
  }
  if (block.language === "mermaid") return diagram(block.text, dark).catch(() => make("figure", "code", make("p", "diagram-wait", strings.code.badDiagram), plainCode(block.text)));
  const shown = make("code", "", block.text);
  colourLater(shown, block.language);
  return make("figure", "code", scrolling(make("pre", "", shown)));
}

/** One element for each block of a text, in the order of `blocksOf`. `finish` comes when they are in their page. */
export async function drawBlocks(text: string, dark: boolean, work?: Work): Promise<HTMLElement[]> {
  const drawn: HTMLElement[] = [];
  for (const block of parseBlocks(text, false, work)) drawn.push(await drawBlock(block, dark));
  return drawn;
}

/** Gives wide tables a box to scroll in, and draws the formulas. */
export async function finish(page: HTMLElement): Promise<HTMLElement> {
  for (const table of page.querySelectorAll("table")) {
    const box = scrolling(make("div", "table-box"));
    table.replaceWith(box);
    box.append(table);
  }
  if (hasMath(page)) await drawMath(page, () => true);
  return page;
}

export async function markdown({ content, dark }: ViewerItem): Promise<HTMLElement> {
  const drawn = await drawBlocks(content, dark);
  keepPlaces(drawn, blocksOf(content));
  return finish(make("article", "markdown page", ...drawn));
}
