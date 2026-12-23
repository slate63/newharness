import "../styles/base.css";
import "../styles/markdown.css";
import "./viewer.css";
import { drawDiagram } from "../markdown/draw-diagram.ts";
import { drawMath, hasMath } from "../markdown/math.ts";
import { parseBlocks } from "../markdown/parse.ts";
import { sanitizeDrawing, sanitizeText } from "../markdown/sanitize.ts";
import type { FrameMessage } from "../panel/frame-message.ts";
import { strings } from "../strings.ts";
import { codeLines, readItem, type ViewerItem } from "./item.ts";

/**
 * Draws one side-panel item inside its isolated frame. The frame has no origin, no session and no connections;
 * all it ever says to the page around it is that it is ready, what went wrong, or which link was clicked.
 */
const tell = (message: FrameMessage): void => parent.postMessage(message, "*");

/** The frame may open nothing itself, so the page around it is told and decides. */
function tellLink(event: MouseEvent): void {
  const address = event.target instanceof Element ? event.target.closest("a[href]")?.getAttribute("href") : null;
  if (!address) return;
  event.preventDefault();
  tell({ type: "link", address });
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

const plainCode = (text: string): HTMLElement => scrolling(make("pre", "", make("code", "", text)));

function code({ content }: ViewerItem): HTMLElement {
  const lines = codeLines(content);
  // The numbers are drawn by the style sheet, so copying the text leaves them out.
  const body = make("code", "lines", ...lines.map((line) => make("span", "line", `${line}\n`)));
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
    if (block.type === "html") page.append(make("div", "markdown-block", sanitizeText(block.html)));
    else if (block.language === "mermaid") page.append(await diagram(block.text, dark).catch(() => make("figure", "code", make("p", "diagram-wait", strings.code.badDiagram), plainCode(block.text))));
    else page.append(make("figure", "code", plainCode(block.text)));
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
    tell({ type: "ready" });
  } catch (error) {
    // The source is always worth showing when the drawing fails.
    target.append(plainCode(item.content));
    tell({ type: "problem", message: item.type === "diagram" ? strings.code.badDiagram : error instanceof Error ? error.message : strings.panel.unreadable });
  }
}
void show();
