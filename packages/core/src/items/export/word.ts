import { type Block, blocksOf, escapeHtml, isDrawn, languageOf, markdownReader, mathBlockClass, mathClass, safeLink, simpleTagsOnly, type Token, type Tokens } from "@newharness/documents";
import { AlignmentType, Document, Footer, type IBaseParagraphStyleOptions, LineRuleType, Packer, PageNumber, Paragraph, Table, TextRun } from "docx";
import { htmlToContent } from "docx/html";
import { latexToMath } from "docx/math";
import { pictureOf } from "../../pictures/header.ts";
import { fileName } from "./file-name.ts";
import type { ExportInput, Writer } from "./run-export.ts";

/** In twentieths of a point, as Word counts. */
const papers = { a4: { width: 11_906, height: 16_838 }, letter: { width: 12_240, height: 15_840 } };
const margin = 1440;
const twipsInPixel = 15;
/** A browser draws diagrams at twice their size, so that they are sharp on paper. */
const drawnAt = 2;
/** Word calls a file with a wider table damaged. */
const mostColumns = 63;
/** Objects inside each other in a formula, about two for each element in the file. Programs give up on files that are nested too deep. */
const mostNested = 100;

/** What could not be put into the file as it is on the screen. */
class Lost {
  formulas = 0;
  diagrams = 0;
  tables = 0;
  html = false;
  sentences(): string[] {
    const asSource = (count: number, name: string) => (count === 0 ? [] : [count === 1 ? `1 ${name} is shown as its source` : `${count} ${name}s are shown as their source`]);
    return [
      ...asSource(this.formulas, "formula").map((words) => `${words}.`), ...asSource(this.diagrams, "diagram").map((words) => `${words}.`),
      ...asSource(this.tables, "table").map((words) => `${words}: Word takes at most ${mostColumns} columns.`), ...(this.html ? ["Some HTML is shown as its source."] : []),
    ];
  }
}

const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const unescapeHtml = (text: string): string => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => entities[entity] ?? entity);

const nestedIn = (value: unknown): number => (typeof value === "object" && value !== null ? 1 + Object.values(value).reduce<number>((most, inner) => Math.max(most, nestedIn(inner)), 0) : 0);
/** Whether Word can show it as an equation. */
function isEquation(latex: string): boolean {
  try { return nestedIn(latexToMath(latex)) <= mostNested; } catch { return false; }
}

const drawnFormula = new RegExp(`<(div|span) class="(?:${mathBlockClass}|${mathClass})">([^<]*)</\\1>`, "g");
/** Puts equations where the reader has put formulas. A `div` here would end the paragraph it stands in. */
const withEquations = (html: string, lost: Lost): string => html.replace(drawnFormula, (_whole, tag: string, escaped: string) => {
  const display = tag === "div" ? ' style="display:block"' : "";
  if (isEquation(unescapeHtml(escaped))) return `<span data-latex="${escaped}"${display}></span>`;
  lost.formulas++;
  return `<code${display}>${escaped}</code>`;
});

/** Tags that were opened in a block and not closed there. They would change all that follows. */
class OpenTags {
  #open = new Map<string, number>();
  see(tag: string): void {
    const [, closing, name = ""] = /^\s*<(\/?)(\w+)/.exec(tag.toLowerCase()) ?? [];
    if (name !== "br") this.#open.set(name, Math.max(0, (this.#open.get(name) ?? 0) + (closing ? -1 : 1)));
  }
  close(): string {
    const tags = [...this.#open].map(([name, count]) => `</${name}>`.repeat(count)).join("");
    this.#open.clear();
    return tags;
  }
}

const sourceOf = ({ raw }: Token): Tokens.Code => ({ type: "code", raw, text: raw.trimEnd() });
const isTable = (token: Token): token is Tokens.Table => token.type === "table";
const isList = (token: Token): token is Tokens.List => token.type === "list";
const isQuote = (token: Token): token is Tokens.Blockquote => token.type === "blockquote";

/** Turns Markdown into the HTML that is read into Word. No address in it is anything but a link that somebody has to click. */
class Pages {
  readonly #lost: Lost;
  readonly #open = new OpenTags();
  readonly #reader = markdownReader({
    image: (address, description) => {
      const link = safeLink(address), words = escapeHtml(description.trim() || link || "Picture");
      return link ? `<a href="${escapeHtml(link)}">${words}</a>` : words;
    },
    html: (source) => {
      const shown = simpleTagsOnly(source);
      if (shown === source) { this.#open.see(source); return shown; }
      this.#lost.html = true;
      return shown.trimEnd().replaceAll("\n", "<br>");
    },
  });
  constructor(lost: Lost) { this.#lost = lost; }

  /** `drawing` gives what stands in place of a diagram, if there is a picture of it. */
  read(markdown: string, drawing?: () => string | undefined): string {
    return this.#withNarrowTables(this.#reader.lexer(markdown).filter(isDrawn)).map((token) => {
      if (drawing && token.type === "code" && languageOf(token.lang) === "mermaid") {
        const picture = drawing();
        if (picture) return picture;
        this.#lost.diagrams++;
      }
      const html = withEquations(this.#reader.parser([token]), this.#lost) + this.#open.close();
      return token.type === "blockMath" ? `<div align="center">${html}</div>` : html;
    }).join("\n");
  }

  #withNarrowTables(tokens: Token[]): Token[] {
    return tokens.map((token) => {
      if (isTable(token) && token.header.length > mostColumns) { this.#lost.tables++; return sourceOf(token); }
      if (isList(token)) return { ...token, items: token.items.map((item) => ({ ...item, tokens: this.#withNarrowTables(item.tokens) })) };
      return isQuote(token) ? { ...token, tokens: this.#withNarrowTables(token.tokens) } : token;
    });
  }
}

type Note = { label: string; text: string };
const noteStart = /^ {0,3}\[\^([^\]\s]{1,200})\]:[ \t]*/;
const indented = /^(?: {4}|\t)/;

/**
 * Takes the texts of footnotes out of a document. The reader does not know them: it takes them for paragraphs, or for the
 * address of a link when they are one word. What is indented below a note belongs to it.
 */
function takeNotes(markdown: string): { rest: string; notes: Note[] } {
  if (!markdown.includes("[^")) return { rest: markdown, notes: [] };
  const blocks = blocksOf(markdown), rest: string[] = [], notes: Note[] = [];
  const mayHoldNotes = (block: Block | undefined, at: number): boolean => !block || at < block.from || block.kind === "paragraph";
  let note: Note | undefined, afterBlank = false, at = 0, index = 0;
  for (const line of markdown.split("\n")) {
    while ((blocks[index]?.to ?? Number.POSITIVE_INFINITY) <= at) index++;
    const start = mayHoldNotes(blocks[index], at + line.search(/\S|$/)) ? noteStart.exec(line) : null;
    const blank = line.trim() === "";
    if (start) notes.push(note = { label: start[1] ?? "", text: line.slice(start[0].length) });
    else if (note && (blank || indented.test(line) || (!afterBlank && mayHoldNotes(blocks[index], at)))) note.text += `\n${line.replace(indented, "")}`;
    else note = undefined;
    rest.push(note ? "" : line);
    afterBlank = blank;
    at += line.length + 1;
  }
  return { rest: rest.join("\n"), notes };
}

const keyOf = (label: string): string => label.toLowerCase();
/** Code and tags, which stay as they are, or what refers to a footnote. */
const reference = /<pre>[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<[^>]*>|\[\^([^\]\s<]{1,200})\]/g;

function documentHtml({ content, pictures }: ExportInput, lost: Lost, room: { width: number; height: number }): string {
  const pages = new Pages(lost);
  const { rest, notes } = takeNotes(content);
  let diagram = 0;
  const main = pages.read(rest, () => {
    const number = diagram++, picture = pictureOf(pictures[number] ?? new Uint8Array(0));
    if (!picture) return undefined;
    const size = Math.min(1 / drawnAt, room.width / picture.width, room.height / picture.height);
    return `<p><img src="diagram:${number}" alt="Diagram" width="${Math.round(picture.width * size)}" height="${Math.round(picture.height * size)}"></p>`;
  });
  const known = new Map(notes.map((note) => [keyOf(escapeHtml(note.label)), note]));
  const used = new Map<Note, number>();
  const body = main.replace(reference, (whole, label?: string) => {
    const note = label === undefined ? undefined : known.get(keyOf(label));
    if (!note) return whole;
    // One footnote has one mark in Word. Further ones only name its number.
    if (used.has(note)) return `<sup>${used.get(note)}</sup>`;
    used.set(note, used.size + 1);
    return `<a href="#note-${used.size}" role="doc-noteref">${used.size}</a>`;
  });
  const unused = notes.filter((note) => !used.has(note)).map(({ label, text }) => pages.read(`\\[^${label}]: ${text}`));
  const items = [...used].map(([{ text }, number]) => `<li id="note-${number}">${pages.read(text)}</li>`);
  return [body, ...unused, ...(items.length ? [`<section role="doc-footnotes"><ol>${items.join("")}</ol></section>`] : [])].join("\n");
}

const looks = `
  table { border-collapse: collapse; }
  th, td { border: 1px solid #a6a6a6; padding: 2px 7px; }
  blockquote { margin-left: 4px; margin-right: 0; padding-left: 12px; border-left: 2px solid #bfbfbf; }
  th { background-color: #f2f2f2; }
  th:not([align]) { text-align: left; }
`;
const heading = (size: number, before: number): IBaseParagraphStyleOptions => ({ run: { size, bold: true, color: "1F1F1F" }, paragraph: { spacing: { before, after: 80 }, keepNext: true, keepLines: true } });

export const word: Writer = async (input) => {
  const { title, paper, pictures } = input;
  const page = papers[paper], lost = new Lost();
  const room = { width: Math.floor((page.width - 2 * margin) / twipsInPixel), height: Math.floor((page.height - 2 * margin) / twipsInPixel) - 40 };
  const children = htmlToContent(documentHtml(input, lost, room), {
    stylesheet: looks, styleMap: { pre: "Code", "blockquote, blockquote p": "Quote", "th, td": "TableText" }, maxImageWidth: room.width,
    images: (source) => pictures[Number(/^diagram:(\d+)$/.exec(source)?.[1])],
  });
  const file = new Document({
    title, creator: "", lastModifiedBy: "",
    styles: {
      default: {
        document: { run: { font: "Calibri", size: 22 }, paragraph: { spacing: { after: 160, line: 264 } } },
        heading1: heading(34, 360), heading2: heading(28, 280), heading3: heading(24, 240), heading4: heading(22, 200), heading5: heading(22, 200), heading6: heading(22, 200),
        listParagraph: { paragraph: { spacing: { after: 60 } } },
      },
      paragraphStyles: [
        { id: "Code", name: "Code", basedOn: "Normal", quickFormat: true, run: { font: "Courier New", size: 19 }, paragraph: { spacing: { after: 160, line: 240 }, shading: { fill: "F5F5F5" } } },
        { id: "Quote", name: "Quote", basedOn: "Normal", quickFormat: true, run: { color: "595959" } },
        { id: "TableText", name: "Table Text", basedOn: "Normal", quickFormat: true, paragraph: { spacing: { before: 40, after: 40, line: 240 } } },
      ],
    },
    sections: [{
      properties: { page: { size: page, margin: { top: margin, right: margin, bottom: margin, left: margin } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT] })] })] }) },
      // Without a paragraph between them, Word joins two tables and sets text close below one.
      children: children.flatMap((child) => (child instanceof Table ? [child, new Paragraph({ spacing: { after: 0, line: 200, lineRule: LineRuleType.EXACT } })] : [child])),
    }],
  });
  return { name: fileName(title, "docx"), mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: await Packer.toBuffer(file), lost: lost.sentences() };
};
