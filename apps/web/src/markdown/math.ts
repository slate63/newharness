import type { renderToString } from "katex";
import { sanitizeMath } from "./sanitize.ts";
import { mathBlockClass, mathClass } from "./parse.ts";

/** Draws formulas in place. The library is large, so it loads the first time a formula appears. */

let render: typeof renderToString | null = null;
let loading: Promise<void> | null = null;
const drawn = new Map<string, DocumentFragment>();

function load(): Promise<void> {
  loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([katex]) => {
    render = katex.renderToString;
  });
  return loading;
}

export const hasMath = (root: ParentNode): boolean => root.querySelector(`.${mathClass}, .${mathBlockClass}`) !== null;

export async function drawMath(root: ParentNode, stillWanted: () => boolean): Promise<void> {
  try {
    await load();
  } catch {
    return; // The formula's source stays readable.
  }
  if (stillWanted()) drawLoaded(root);
}

/** The formula as markup, or null when it is nested too deeply to be drawn. Then its source stays readable. */
function drawingOf(draw: typeof renderToString, tex: string, displayMode: boolean): string | null {
  try {
    return draw(tex, { displayMode, throwOnError: false, trust: false, strict: "ignore", maxSize: 20, maxExpand: 500, errorColor: "inherit" });
  } catch {
    return null;
  }
}

/** Returns false when the library has not arrived yet. */
export function drawLoaded(root: ParentNode): boolean {
  if (!render) return false;
  for (const element of root.querySelectorAll(`.${mathClass}, .${mathBlockClass}`)) {
    if (element.childElementCount > 0) continue;
    const tex = element.textContent;
    const displayMode = element.classList.contains(mathBlockClass);
    const key = `${displayMode}${tex}`;
    let result = drawn.get(key);
    if (!result) {
      const drawing = drawingOf(render, tex, displayMode);
      if (drawing === null) continue;
      result = sanitizeMath(drawing);
      if (drawn.size > 500) drawn.clear();
      drawn.set(key, result);
    }
    element.replaceChildren(document.importNode(result, true));
  }
  return true;
}
