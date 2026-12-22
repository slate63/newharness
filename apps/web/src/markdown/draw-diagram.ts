import { sanitizeDrawing } from "./sanitize.ts";

const numbered = (name: string, first: number, count: number, greys: string[]): Record<string, string> =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`${name}${first + index}`, greys[index % greys.length] ?? ""]));
/** The library works out the rest of its palette from these, and needs plain colours rather than style variables. Neighbouring slices and branches need greys that are far apart. */
const lightColours = {
  darkMode: false, background: "#ffffff", primaryColor: "#efefef", primaryBorderColor: "#5c5c5c", primaryTextColor: "#171717", secondaryColor: "#e0e0e0", tertiaryColor: "#fafafa",
  lineColor: "#5c5c5c", textColor: "#171717", noteBkgColor: "#fafafa", noteBorderColor: "#7e7e7e", noteTextColor: "#171717",
  ...numbered("pie", 1, 12, ["#8c8c8c", "#dedede", "#b0b0b0", "#ececec", "#9e9e9e", "#cacaca"]), pieOpacity: "1", pieStrokeColor: "#fafafa", pieOuterStrokeColor: "#5c5c5c", pieSectionTextColor: "#171717",
  ...numbered("git", 0, 8, ["#b4b4b4", "#8e8e8e", "#cfcfcf", "#a2a2a2"]), ...numbered("cScale", 0, 12, ["#dedede", "#c4c4c4", "#d2d2d2", "#b6b6b6"]),
  xyChart: { plotColorPalette: "#a2a2a2, #171717, #cacaca, #5c5c5c" },
};
const darkColours = {
  darkMode: true, background: "#161616", primaryColor: "#2a2a2a", primaryBorderColor: "#a8a8a8", primaryTextColor: "#ededed", secondaryColor: "#3a3a3a", tertiaryColor: "#1e1e1e",
  lineColor: "#a8a8a8", textColor: "#ededed", noteBkgColor: "#1e1e1e", noteBorderColor: "#828282", noteTextColor: "#ededed",
  ...numbered("pie", 1, 12, ["#6a6a6a", "#333333", "#505050", "#2a2a2a", "#5e5e5e", "#424242"]), pieOpacity: "1", pieStrokeColor: "#1e1e1e", pieOuterStrokeColor: "#a8a8a8", pieSectionTextColor: "#ffffff",
  ...numbered("git", 0, 8, ["#b8b8b8", "#8c8c8c", "#d4d4d4", "#a2a2a2"]), ...numbered("cScale", 0, 12, ["#4a4a4a", "#626262", "#565656", "#6e6e6e"]),
  xyChart: { plotColorPalette: "#6a6a6a, #ededed, #424242, #a8a8a8" },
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
