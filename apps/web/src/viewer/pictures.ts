import { type Block, blocksOf, splitSlides } from "@newharness/documents";
import { drawDiagram } from "../markdown/draw-diagram.ts";
import { sanitizeDrawing } from "../markdown/sanitize.ts";
import { mostDiagrams } from "../panel/frame-message.ts";
import type { ViewerItem } from "./item.ts";

/** Pictures of drawings and diagrams, always in the light colours and on white, because they go into files that are printed or shown elsewhere. */

const longestSide = 4000;
const mostBytes = 8 * 1024 * 1024;
/** Of all diagrams of a document together. They travel to the server in one message, as text that is a third longer. */
const mostTogether = 1_850_000;

type Drawing = { text: string; width: number; height: number };

/** A length in points, or 0 when it depends on what is around the drawing. */
function lengthOf({ baseVal }: SVGAnimatedLength, isGiven: boolean): number {
  try {
    return isGiven && baseVal.unitType !== SVGLength.SVG_LENGTHTYPE_PERCENTAGE ? baseVal.value : 0;
  } catch {
    return 0; // Some browsers cannot work out a length in letters for what is not in the page.
  }
}

/** The drawing as a file of its own, which says how large it is: programs other than browsers need that, and so does a canvas. */
function standingAlone(drawn: DocumentFragment): Drawing {
  const svg = drawn.querySelector("svg");
  if (!svg) throw new Error("There is no drawing.");
  const box = svg.viewBox.baseVal;
  const [boxWidth, boxHeight] = box && box.width > 0 && box.height > 0 ? [box.width, box.height] : [0, 0];
  let width = lengthOf(svg.width, svg.hasAttribute("width")), height = lengthOf(svg.height, svg.hasAttribute("height"));
  if (!(width > 0) && !(height > 0)) [width, height] = [boxWidth || 300, boxHeight || 150];
  else if (!(width > 0)) width = boxWidth ? (height * boxWidth) / boxHeight : 300;
  else if (!(height > 0)) height = boxWidth ? (width * boxHeight) / boxWidth : 150;
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  return { text: new XMLSerializer().serializeToString(svg), width, height };
}

function loaded(address: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image));
    image.addEventListener("error", () => reject(new Error("The drawing cannot be read.")));
    image.src = address;
  });
}

async function pngOf({ text, width, height }: Drawing, wanted = 2): Promise<ArrayBuffer> {
  // An address that holds the drawing itself: the canvas may be read afterwards, though this frame has no origin.
  const image = await loaded(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`);
  for (let scale = Math.min(wanted, longestSide / width, longestSide / height); ; scale /= 2) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("There is no canvas.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, "image/png"); });
    if (blob?.type !== "image/png") throw new Error("The canvas cannot be read.");
    if (blob.size <= mostBytes) return blob.arrayBuffer();
  }
}

const isDiagram = ({ kind, language }: Block): boolean => kind === "code" && language === "mermaid";
/** In the order in which the server meets them. Notes of slides have none: they stay text. */
const diagramsIn = ({ type, content }: ViewerItem): string[] =>
  (type === "slides" ? splitSlides(content).flatMap(({ blocks }) => blocks) : blocksOf(content)).filter(isDiagram).slice(0, mostDiagrams).map(({ text }) => text);

/** One for each diagram, empty where it cannot be drawn. */
async function allDiagrams(item: ViewerItem): Promise<ArrayBuffer[]> {
  const drawings: (Drawing | null)[] = [];
  for (const source of diagramsIn(item)) drawings.push(await drawDiagram(source, false).then(standingAlone).catch(() => null));
  const pictures = async (scale: number): Promise<ArrayBuffer[]> => {
    const made: ArrayBuffer[] = [];
    for (const drawing of drawings) made.push(drawing ? await pngOf(drawing, scale).catch(() => new ArrayBuffer(0)) : new ArrayBuffer(0));
    return made;
  };
  const sharp = await pictures(2);
  // Coarser pictures of all are better than none of some.
  return sharp.reduce((sum, { byteLength }) => sum + byteLength, 0) <= mostTogether ? sharp : pictures(1);
}

export async function picturesOf(item: ViewerItem, what: "png" | "svg" | "diagrams"): Promise<ArrayBuffer[]> {
  if (what === "diagrams") return allDiagrams(item);
  if (item.type !== "svg" && item.type !== "diagram") throw new Error("This item is no drawing.");
  const drawing = standingAlone(item.type === "svg" ? sanitizeDrawing(item.content) : await drawDiagram(item.content, false));
  return [what === "png" ? await pngOf(drawing) : new TextEncoder().encode(drawing.text).buffer];
}
