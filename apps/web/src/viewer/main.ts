import "../styles/base.css";
import "../styles/markdown.css";
import "../styles/code.css";
import "./viewer.css";
import "./print.css";
import { type FrameMessage, type Made, readFrameRequest } from "../panel/frame-message.ts";
import { strings } from "../strings.ts";
import { code, colour, diagram, make, markdown, plainCode, svg } from "./draw.ts";
import { readItem, type ViewerItem } from "./item.ts";
import { startMarking } from "./marking.ts";
import { picturesOf } from "./pictures.ts";
import { present } from "./present.ts";
import { printItem, showPage } from "./print.ts";
import { sheets } from "./sheet.ts";
import { fitSlides, slides } from "./slides.ts";
import { webPageOf } from "./web-page.ts";

/**
 * Draws one side-panel item inside its isolated frame, or in a tab of its own under the same rules: slides that are presented, and any item that is printed.
 * The frame has no origin, no session and no connections;
 * all it ever says to the page around it is that it is ready, what went wrong, which link was clicked, how far it was scrolled, or which blocks are marked.
 * When it is asked, it also hands out files of what it draws.
 */
const tell = (message: FrameMessage): void => { if (parent !== window) parent.postMessage(message, "*"); };

/** The frame may open nothing itself, so the page around it is told and decides. */
function tellLink(event: MouseEvent): void {
  const address = event.target instanceof Element ? event.target.closest("a[href]")?.getAttribute("href") : null;
  if (!address) return;
  event.preventDefault();
  tell({ type: "link", address });
}

/** What the page around this frame gives along with its address. */
const given = new URLSearchParams(location.hash.slice(1));

/** While somebody writes, the item is drawn anew in another frame, which begins where this one was. */
function keepPlace(): void {
  scrollTo({ top: Number(/^\d+$/.exec(given.get("at") ?? "")?.[0] ?? 0), behavior: "instant" });
  addEventListener("scroll", () => tell({ type: "scroll", at: Math.round(scrollY) }), { passive: true });
}

const draw: Record<Exclude<ViewerItem["type"], "html">, (item: ViewerItem) => HTMLElement | Promise<HTMLElement>> = {
  markdown, code, svg, slides, sheet: ({ content }) => sheets(content), diagram: ({ content, dark }) => diagram(content, dark),
};

async function filesOf(item: ViewerItem, what: Made): Promise<ArrayBuffer[]> {
  if (what !== "page") return picturesOf(item, what);
  const page = await markdown({ ...item, dark: false });
  await colour().catch(() => undefined);
  return [webPageOf(page, item.title)];
}

/** Only the page around this frame is answered. */
function makeWhenAsked(item: ViewerItem): void {
  addEventListener("message", ({ source, data }) => {
    const asked = source === parent ? readFrameRequest(data) : null;
    if (!asked) return;
    const { request, what } = asked;
    filesOf(item, what).then((files) => parent.postMessage({ type: "made", request, files } satisfies FrameMessage, "*", files), (error: unknown) => tell({ type: "problem", message: String(error), request }));
  });
}

async function show(): Promise<void> {
  const item = readItem(document.getElementById("item")?.textContent ?? "");
  if (!item) return tell({ type: "problem", message: strings.panel.unreadable });
  document.documentElement.dataset["theme"] = item.dark ? "dark" : "light";
  document.title = item.title || strings.panel.untitled;
  if (item.type === "html") {
    showPage(item.content);
    return printItem(item);
  }
  makeWhenAsked(item);
  // This frame is not seen, so nothing is drawn before it is asked for.
  if (location.hash === "#make") return tell({ type: "ready" });
  const target = make("main", "viewer");
  target.addEventListener("click", tellLink);
  document.body.append(target);
  try {
    const drawn = await draw[item.type](item);
    target.append(drawn);
    if (item.type === "slides" && item.mode !== "print") fitSlides(drawn);
    if (item.mode === "present") present(target);
    else if (item.mode !== "print") keepPlace();
    if (item.mode === "point" || (item.mode === "show" && given.has("mark"))) startMarking(target, item.mode === "point", tell);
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
