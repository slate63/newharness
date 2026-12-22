import { sanitizeDrawing } from "./sanitize.ts";

/** The library works out the rest of its palette from these, and needs plain colours rather than style variables. */
const lightColours = {
  darkMode: false, background: "#ffffff", primaryColor: "#d8eae7", primaryBorderColor: "#0b625e", primaryTextColor: "#16201e", secondaryColor: "#eaefed", tertiaryColor: "#f5f8f7",
  lineColor: "#4d5e59", textColor: "#16201e", noteBkgColor: "#fbf0d6", noteTextColor: "#16201e",
};
const darkColours = {
  darkMode: true, background: "#1c2423", primaryColor: "#17383a", primaryBorderColor: "#63c9c0", primaryTextColor: "#e3eae8", secondaryColor: "#26302e", tertiaryColor: "#1c2423",
  lineColor: "#a0b0ab", textColor: "#e3eae8", noteBkgColor: "#362b14", noteTextColor: "#e3eae8",
};

let counter = 0;
// The library keeps one configuration, so drawings take turns.
let queue: Promise<unknown> = Promise.resolve();

/** One finished diagram as sanitised nodes. Rejects when the source cannot be drawn. */
export function drawDiagram(source: string, dark: boolean): Promise<DocumentFragment> {
  const next = queue.then(async () => {
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({
      startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: dark ? darkColours : lightColours, imageLabels: false, fontFamily: 'system-ui, "Segoe UI", sans-serif',
      // Directives inside a diagram cannot change these.
      secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "imageLabels", "theme", "themeCSS", "themeVariables", "fontFamily"],
      suppressErrorRendering: true,
    });
    return sanitizeDrawing((await mermaid.render(`nh-diagram-${++counter}`, source)).svg);
  });
  queue = next.catch(() => undefined);
  return next;
}
