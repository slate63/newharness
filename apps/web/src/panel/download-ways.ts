import { type ExportFormat, exportsOf, type PanelType } from "@newharness/protocol";
import { strings } from "../strings.ts";

const { formats } = strings.items.download;
/** Files that the browser makes itself, by printing or from what the frame has drawn. */
export type BrowserFormat = "pdf" | "page" | "png" | "svg";
/** `source` is the item's text as it is. */
export type Way = "source" | BrowserFormat | ExportFormat;

/** The order in the menu, the most likely first. It names those that cannot be made yet too. `md` is not among them, because a document's source is that very file. */
const order: Record<PanelType, readonly Way[]> = {
  markdown: ["docx", "pdf", "page", "source"], slides: ["pptx", "pdf", "source"], sheet: ["xlsx", "csv", "pdf", "source"], svg: ["source", "png"], diagram: ["svg", "png", "source"], html: ["source", "pdf"], code: ["source"],
};
/** What the source of a kind is called where that says more than "Source". */
const sourceNames: Partial<Record<PanelType, string>> = { markdown: formats.md, slides: formats.md, svg: formats.svg, html: formats.page };

/** What stands in the menu for a kind of item. `made` are the formats of the server, and `inBrowser` those of the browser, that exist. */
export function waysOf(type: PanelType, made: readonly ExportFormat[], inBrowser: readonly string[]): { way: Way; name: string }[] {
  const exists = (way: Way): boolean => way === "source" || inBrowser.includes(way) || (isServerFormat(way) && exportsOf[type].includes(way) && made.includes(way));
  return order[type].filter(exists).map((way) => ({ way, name: way === "source" ? (sourceNames[type] ?? formats.source) : formats[way] }));
}
export const isServerFormat = (way: Way): way is ExportFormat => Object.values(exportsOf).some((formatsOfKind) => (formatsOfKind as readonly Way[]).includes(way));

/** The paper of the country the browser is set to. */
export const paperFor = (language: string): "a4" | "letter" => (["US", "CA"].includes(new Intl.Locale(language).region ?? "") ? "letter" : "a4");
