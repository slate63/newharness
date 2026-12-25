import { type Block, safeLink, type Token, type Tokens } from "@newharness/documents";
import { parseHTML } from "linkedom";

/** How a piece of text looks. `raise` is 1 for a text set higher and -1 for one set lower. */
export type Look = { bold?: boolean; italic?: boolean; strike?: boolean; underline?: boolean; marked?: boolean; fixed?: boolean; raise?: 1 | -1; link?: string };
/** A line end in `text` starts a new line in the same paragraph. */
export type Run = Look & { text: string };
/** `level` makes the type smaller, `indent` counts the steps from the left. `bullet` is a sign, or the number that its list begins with here. */
export type Paragraph = { runs: Run[]; level: number; indent: number; bullet?: string | number };
export type Cell = { runs: Run[]; align: "left" | "center" | "right" | null };
export type Picture = { bytes: Uint8Array; width: number; height: number };
export type Part = { kind: "text"; paragraphs: Paragraph[] } | { kind: "table"; rows: Cell[][] } | ({ kind: "picture" } & Picture);

/** How many things stand in the file as their source. */
export type Sources = { diagrams: number; formulas: number; html: number };

const entity = /&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|\w{1,40});/g;
const known = new Map<string, string>();
/** The reader leaves such signs as they were written, because it makes HTML of them. */
const decoded = (text: string): string => text.replace(entity, (written) => {
  const kept = known.get(written);
  if (kept !== undefined) return kept;
  // Named as text here: the library's own types say so only where the browser's types are loaded too.
  const sign: string = parseHTML(`<p>${written}</p>`).document.querySelector("p")?.textContent ?? written;
  known.set(written, sign);
  return sign;
});

/** What the program could not take as an address would make it doubt the whole file. */
const longestAddress = 2000;
function addressOf(written: string): string | undefined {
  const link = safeLink(decoded(written));
  if (!link) return undefined;
  const [before = "", ...fragments] = link.split("#");
  const address = [before, ...(fragments.length ? [fragments.join("%23")] : [])].join("#").replace(/%(?![\da-fA-F]{2})/g, "%25").replace(/[^!#$%&'()*+,\-./\w:;=?@~[\]]/gu, encodeURIComponent);
  return address.length > longestAddress ? undefined : address;
}

const looks: Record<string, Look> = {
  b: { bold: true }, strong: { bold: true }, i: { italic: true }, em: { italic: true }, u: { underline: true }, s: { strike: true }, del: { strike: true },
  sub: { raise: -1 }, sup: { raise: 1 }, mark: { marked: true }, kbd: { fixed: true },
};
const comments = /<!--[^]*?(?:-->|$)/g;
/** A tag as in `simpleTagsOnly`. */
const simpleTag = /^\s*<(\/?)(br|b|strong|i|em|u|s|del|sub|sup|mark|kbd)\s*\/?>\s*$/i;

/** The text of one line of tokens. */
export function runsOf(tokens: Token[], sources: Sources, look: Look = {}): Run[] {
  const runs: Run[] = [];
  /** What the tags that are open here say. */
  const open: string[] = [];
  let now = look;
  for (const token of tokens as Tokens.Generic[]) {
    const add = (text: string, more: Look = {}): void => { if (text) runs.push({ ...now, ...more, text }); };
    const inside = (more: Look = {}): void => { for (const run of runsOf(token.tokens ?? [], sources, { ...now, ...more })) runs.push(run); };
    switch (token.type) {
      case "strong": inside({ bold: true }); break;
      case "em": inside({ italic: true }); break;
      case "del": inside({ strike: true }); break;
      case "codespan": add(token["text"], { fixed: true }); break;
      case "br": add("\n"); break;
      case "checkbox": break;
      case "plain": case "escape": add(token["text"]); break;
      case "inlineMath":
        sources.formulas++;
        add(token["tex"], { fixed: true });
        break;
      case "link": {
        const link = addressOf(token["href"]);
        inside(link === undefined ? {} : { link });
        break;
      }
      // A picture is never fetched, and nothing in the file names it as one.
      case "image": {
        const link = addressOf(token["href"]);
        add(decoded(token["text"]).trim() || link || "Picture", link === undefined ? {} : { link });
        break;
      }
      case "html": {
        const [, closing, name = ""] = simpleTag.exec(token["text"]) ?? [], tag = name.toLowerCase();
        if (tag === "br") add("\n");
        else if (tag) {
          // One look is enough, however often it is opened.
          const at = open.lastIndexOf(tag);
          if (closing && at >= 0) open.splice(at, 1);
          else if (!closing && at < 0) open.push(tag);
          now = open.reduce<Look>((all, each) => ({ ...all, ...looks[each] }), look);
        } else {
          const text = String(token["text"]).replace(comments, "");
          if (text.trim()) sources.html++;
          add(text);
        }
        break;
      }
      default:
        if (token.tokens) inside();
        else if (typeof token["text"] === "string") add(decoded(token["text"]).replace(/\s*\n\s*/g, " "));
    }
  }
  return runs;
}

const lines = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").trimEnd();
const isDiagram = (token: Tokens.Generic): boolean => token.type === "code" && /^mermaid(?:\s|$)/i.test(String(token["lang"] ?? "").trim());
type Place = { level: number; indent: number; look: Look };

/** What stands on a slide, from top to bottom. Texts that follow each other are one part. */
class Reader {
  readonly parts: Part[] = [];
  readonly #sources: Sources;
  constructor(sources: Sources) { this.#sources = sources; }

  #add(paragraph: Paragraph): void {
    const last = this.parts.at(-1);
    if (last?.kind === "text") last.paragraphs.push(paragraph);
    else this.parts.push({ kind: "text", paragraphs: [paragraph] });
  }

  read(token: Tokens.Generic, place: Place, picture?: Picture): void {
    const add = (runs: Run[]): void => { if (runs.length) this.#add({ runs, level: place.level, indent: place.indent }); };
    const fixed = (text: string): void => add(lines(text) ? [{ ...place.look, text: lines(text), fixed: true }] : []);
    switch (token.type) {
      case "space": case "def": case "hr": case "checkbox": break;
      case "heading": add(runsOf(token.tokens ?? [], this.#sources, { ...place.look, bold: true })); break;
      case "blockquote": for (const inner of token.tokens ?? []) this.read(inner, { ...place, indent: place.indent + 1, look: { ...place.look, italic: true } }); break;
      case "list": this.#list(token as Tokens.List, place); break;
      case "table": this.parts.push({ kind: "table", rows: [token["header"], ...token["rows"]].map((cells: Tokens.TableCell[]) => cells.map(({ tokens, align }) => ({ runs: runsOf(tokens, this.#sources), align }))) }); break;
      case "code":
        if (picture) this.parts.push({ kind: "picture", ...picture });
        else {
          if (isDiagram(token)) this.#sources.diagrams++;
          fixed(token["text"]);
        }
        break;
      case "blockMath":
        this.#sources.formulas++;
        fixed(token["tex"]);
        break;
      case "html": {
        const text = String(token["text"]).replace(comments, "").trim();
        if (!text || simpleTag.test(text)) break;
        this.#sources.html++;
        add([{ ...place.look, text: lines(text) }]);
        break;
      }
      default: add(runsOf(token.tokens ?? [token as Token], this.#sources, place.look));
    }
  }

  #list({ ordered, start, items }: Tokens.List, { level, indent, look }: Place): void {
    const numberOf = (index: number): number => Math.min(Math.max(Number(start) || 1, 1) + index, 32_000);
    let first = numberOf(0);
    items.forEach((item, index) => {
      const bullet = item.task ? (item.checked ? "☑" : "☐") : ordered ? first : "•";
      const inner = item.tokens.filter(({ type }) => type !== "space" && type !== "checkbox") as Tokens.Generic[];
      const text = inner[0]?.type === "text" || inner[0]?.type === "paragraph" ? inner.shift() : undefined;
      this.#add({ runs: text ? runsOf(text.tokens ?? [text as Token], this.#sources, look) : [], level, indent: indent + 1, bullet });
      for (const token of inner) {
        this.read(token, { level: token.type === "list" ? level + 1 : level, indent: indent + 1, look });
        // The program begins to count anew behind a paragraph without a number.
        if (token.type !== "list") first = numberOf(index + 1);
      }
    });
  }
}

/** `pictures` gives the drawn diagram of the block that begins at a place in the text. */
export function partsOf(tokens: Token[], sources: Sources, blocks: Block[] = [], pictures: ReadonlyMap<number, Picture> = new Map()): Part[] {
  const reader = new Reader(sources);
  tokens.forEach((token, index) => reader.read(token as Tokens.Generic, { level: 0, indent: 0, look: {} }, pictures.get(blocks[index]?.from ?? -1)));
  return reader.parts;
}
