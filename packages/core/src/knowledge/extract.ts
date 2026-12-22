import { extname } from "node:path";
import { unzipSync } from "fflate";

export type Extracted = { kind: "text"; text: string; pages?: number } | { kind: "image" } | { kind: "scan"; pages: number } | { kind: "unknown" };

const imageTypes: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const officeTypes: Record<string, string> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export function mediaType(name: string): string {
  const extension = extname(name).toLowerCase();
  return imageTypes[extension] ?? officeTypes[extension] ?? ({ ".pdf": "application/pdf", ".csv": "text/csv", ".json": "application/json", ".md": "text/markdown", ".html": "text/html" } as Record<string, string>)[extension] ?? "text/plain";
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (text: string) => text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => (name.startsWith("#") ? String.fromCodePoint(Number(name[1]?.toLowerCase() === "x" ? `0${name.slice(1)}` : name.slice(1))) : (entities[name] ?? whole)));
const largestPart = 60_000_000;

function office(bytes: Uint8Array, wanted: RegExp): Record<string, string> {
  let total = 0;
  const parts = unzipSync(bytes, { filter: (file) => { if (!wanted.test(file.name)) return false; total += file.originalSize; if (total > largestPart) throw new Error("The document is too large."); return true; } });
  return Object.fromEntries(Object.entries(parts).map(([name, part]) => [name, new TextDecoder().decode(part)]));
}
const byNumber = (a: string, b: string) => Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0);

function word(bytes: Uint8Array): string {
  const xml = office(bytes, /^word\/document\.xml$/)["word/document.xml"] ?? "";
  // The last pattern also takes a tag that is never closed, so no "<" of the markup is left.
  return unescape(xml
    .replace(/<w:pStyle w:val="Heading(\d)"\/>/g, (_whole, level: string) => `\u0001${"#".repeat(Number(level))} `).replace(/<w:pStyle w:val="Title"\/>/g, "\u0001# ")
    .replace(/<w:tab\/>/g, "\t").replace(/<w:br[^>]*\/>/g, "\n").replace(/<\/w:tc>/g, " | ").replace(/<\/w:tr>/g, "\n").replace(/<\/w:p>(?=\s*<\/w:tc>)/g, " ").replace(/<\/w:p>/g, "\n")
    .replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/g, "").replace(/<[^>]*(?:>|$)/g, "")).split("\u0001").join("").replace(/\n{3,}/g, "\n\n").trim();
}
function slides(bytes: Uint8Array): string {
  const parts = office(bytes, /^ppt\/(slides|notesSlides)\/\w+\.xml$/);
  const read = (xml: string) => unescape((xml.match(/<a:p>[\s\S]*?<\/a:p>|<a:p [\s\S]*?<\/a:p>/g) ?? []).map((p) => (p.match(/<a:t>([\s\S]*?)<\/a:t>/g) ?? []).map((t) => t.slice(5, -6)).join("")).filter(Boolean).join("\n"));
  return Object.keys(parts).filter((name) => name.includes("/slides/")).sort(byNumber).map((name, index) => {
    const notes = parts[name.replace("/slides/slide", "/notesSlides/notesSlide")];
    return `## Slide ${index + 1}\n${read(parts[name] ?? "")}${notes ? `\nNotes: ${read(notes)}` : ""}`;
  }).join("\n\n");
}
function sheets(bytes: Uint8Array): string {
  const parts = office(bytes, /^xl\/(workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/);
  const shared = (parts["xl/sharedStrings.xml"]?.match(/<si>[\s\S]*?<\/si>|<si\/>/g) ?? []).map((si) => unescape((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")));
  const names = [...(parts["xl/workbook.xml"] ?? "").matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => unescape(m[1] ?? ""));
  return Object.keys(parts).filter((name) => name.includes("worksheets")).sort(byNumber).map((name, index) => {
    const rows = [...(parts[name] ?? "").matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) => {
      const cells: string[] = [];
      for (const [, attributes = "", inner = ""] of (row[1] ?? "").matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const letters = /r="([A-Z]+)/.exec(attributes)?.[1] ?? "A";
        const column = [...letters].reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0) - 1;
        const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? "";
        if (column < 500) cells[column] = /t="s"/.test(attributes) ? (shared[Number(value)] ?? "") : unescape(value);
      }
      return Array.from(cells, (cell) => cell ?? "").join(" | ");
    });
    return `## ${names[index] ?? `Sheet ${index + 1}`}\n${rows.join("\n")}`;
  }).join("\n\n");
}
async function pdf(bytes: Uint8Array): Promise<Extracted> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true, isEvalSupported: false, verbosity: 0 } as never).promise;
  const pages: string[] = [];
  for (let number = 1; number <= Math.min(document.numPages, 2000); number++) {
    const content = await (await document.getPage(number)).getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
  }
  if (pages.join("").replace(/\s/g, "").length < 20 * pages.length) return { kind: "scan", pages: document.numPages };
  return { kind: "text", pages: document.numPages, text: pages.map((text, index) => `## Page ${index + 1}\n${text.trim()}`).join("\n\n") };
}

/** Turns a file into text without leaving the server. */
export async function extractText(bytes: Uint8Array, name: string): Promise<Extracted> {
  const extension = extname(name).toLowerCase();
  if (imageTypes[extension]) return { kind: "image" };
  if (extension === ".pdf") return pdf(bytes);
  if (extension === ".docx") return { kind: "text", text: word(bytes) };
  if (extension === ".pptx") return { kind: "text", text: slides(bytes) };
  if (extension === ".xlsx") return { kind: "text", text: sheets(bytes) };
  if (bytes.subarray(0, 8000).includes(0)) return { kind: "unknown" };
  const text = new TextDecoder("utf-8").decode(bytes);
  return { kind: "text", text: text.replace(/^\uFEFF/, "") };
}
