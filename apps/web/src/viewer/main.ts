import "../styles/base.css";
import "../styles/markdown.css";
import "../styles/code.css";
import "./viewer.css";
import "./print.css";
import type { FrameMessage } from "../panel/frame-message.ts";
import { strings } from "../strings.ts";
import { code, colour, diagram, make, markdown, plainCode, svg } from "./draw.ts";
import { readItem, type ViewerItem } from "./item.ts";
import { present } from "./present.ts";
import { printItem, showPage } from "./print.ts";
import { sheets } from "./sheet.ts";
import { fitSlides, slides } from "./slides.ts";

/**
 * Draws one side-panel item inside its isolated frame, or in a tab of its own under the same rules: slides that are presented, and any item that is printed.
 * The frame has no origin, no session and no connections;
 * all it ever says to the page around it is that it is ready, what went wrong, which link was clicked, or how far it was scrolled.
 */
const tell = (message: FrameMessage): void => { if (parent !== window) parent.postMessage(message, "*"); };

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

const draw: Record<Exclude<ViewerItem["type"], "html">, (item: ViewerItem) => HTMLElement | Promise<HTMLElement>> = {
  markdown, code, svg, slides, sheet: ({ content }) => sheets(content), diagram: ({ content, dark }) => diagram(content, dark),
};

async function show(): Promise<void> {
  const item = readItem(document.getElementById("item")?.textContent ?? "");
  if (!item) return tell({ type: "problem", message: strings.panel.unreadable });
  document.documentElement.dataset["theme"] = item.dark ? "dark" : "light";
  document.title = item.title || strings.panel.untitled;
  if (item.type === "html") {
    showPage(item.content);
    return printItem(item);
  }
  const target = make("main", "viewer");
  target.addEventListener("click", tellLink);
  document.body.append(target);
  try {
    const drawn = await draw[item.type](item);
    target.append(drawn);
    if (item.type === "slides" && item.mode !== "print") fitSlides(drawn);
    if (item.mode === "present") present(target);
    else if (item.mode !== "print") keepPlace();
    tell({ type: "ready" });
    const coloured = colour().catch(() => undefined);
    if (item.mode === "print") await coloured;
  } catch (error) {
    // The source is always worth showing when the drawing fails.
    target.append(plainCode(item.content));
    tell({ type: "problem", message: item.type === "diagram" ? strings.code.badDiagram : error instanceof Error ? error.message : strings.panel.unreadable });
  }
  if (item.mode === "print") await printItem(item, target);
}
void show();
