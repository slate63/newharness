import type { MarkedToken, PlainToken, Token, Tokens } from "@newharness/documents";
import { tokensOf } from "../markdown/parse.ts";
import { strings } from "../strings.ts";

/** What of a reply is read aloud, in pieces that are said one after the other. Works on the tokens of the text, without a page. */

export type Piece = { /** Index of the block that `parseBlocks` gives for this text. */ block: number; text: string };

const longest = 200;
/** A table with more columns or rows than this is not read cell by cell. */
const smallTable = 3;

export const piecesOf = (markdown: string): Piece[] => piecesIn(tokensOf(markdown));

/** Blocks that only grow at their end. A table or code is said by its size, which is known only once it is whole. */
const growing = new Set(["paragraph", "heading", "text", "list", "blockquote"]);
/** Marks that mean something else once their other half is written. */
const halfWritten = /[*`[$<]/;
/** The pieces of a text that is still being written which will not change any more: all but its last sentence. */
export function certainPieces(markdown: string): Piece[] {
  const tokens = tokensOf(markdown), pieces = piecesIn(tokens);
  const last = tokens.length - 1;
  const before = pieces.filter(({ block }) => block < last);
  if (!growing.has(tokens[last]?.type ?? "")) return before;
  const now = pieces.slice(before.length, -1);
  const unsure = now.findIndex(({ text }) => halfWritten.test(text));
  return [...before, ...(unsure < 0 ? now : now.slice(0, unsure))];
}

function piecesIn(tokens: readonly Token[]): Piece[] {
  return tokens.flatMap((token, block) => {
    const words = new Words();
    words.read([token]);
    return words.finished().flatMap(sentencesOf).flatMap(shortened).map((text) => ({ block, text }));
  });
}

/** HTML in a line of text, which does not separate the words around it. */
const inLine = new Set(["a", "abbr", "b", "code", "del", "em", "i", "ins", "kbd", "mark", "s", "samp", "small", "span", "strong", "sub", "sup", "u", "var"]);
/** HTML whose content is not drawn either. */
const notDrawn = new Set(["audio", "head", "iframe", "math", "noembed", "noframes", "noscript", "script", "style", "svg", "template", "title", "video", "xmp"]);

/** Collects the words of tokens. Each paragraph, heading, entry of a list, row of a table and piece of code is a passage of its own. */
class Words {
  readonly #passages: string[] = [];
  #now = "";
  /** The element whose content is passed over until it ends. */
  #hidden: string | null = null;
  /** Inside `<pre>`, of which only the lines are counted. */
  #code = false;

  read(tokens: readonly Token[]): void {
    for (const token of tokens) this.#token(token as MarkedToken | { type: "blockMath" | "inlineMath" } | PlainToken);
  }
  finished(): string[] {
    this.#end();
    return this.#passages;
  }

  #token(token: MarkedToken | { type: "blockMath" | "inlineMath" } | PlainToken): void {
    switch (token.type) {
      case "heading": case "paragraph": case "blockquote": case "list_item": return this.#passage(token.tokens);
      case "list": return token.items.forEach((item) => this.#passage(item.tokens));
      case "table": return this.#passage([], tableWords(token));
      case "code": return this.#passage([], [strings.voice.code(linesOf(token.text))]);
      case "html": return this.#html(token.text);
      case "strong": case "em": case "del": return this.read(token.tokens);
      case "link": return this.#link(token);
      case "image": return this.#add(decoded(token.text).trim() || strings.voice.picture);
      case "blockMath": case "inlineMath": return this.#add(strings.voice.formula);
      case "br": return this.#add(" ");
      case "codespan": case "escape": case "plain": return this.#add(token.text);
      // As a block it holds what stands in its line, for example in an entry of a list.
      case "text": return token.tokens ? this.#passage(token.tokens) : this.#add(decoded(token.text));
      case "checkbox": case "def": case "hr": case "space": return;
    }
  }

  #passage(tokens: readonly Token[], whole: readonly string[] = []): void {
    this.#end();
    this.read(tokens);
    this.#passages.push(...whole);
    this.#end();
  }

  #link({ autolink, tokens }: Tokens.Link & { autolink?: boolean }): void {
    if (autolink) return this.#add(strings.voice.link);
    this.read(tokens);
  }

  #add(text: string): void {
    if (this.#hidden === null) this.#now += text;
  }

  #end(): void {
    const text = this.#now;
    this.#now = "";
    if (!text.trim()) return;
    if (this.#code) this.#passages.push(strings.voice.code(linesOf(text.trim())));
    else {
      const words = text.split(/\s/).filter((word) => word !== "").map(withoutAddress).join(" ");
      const { link, formula, picture, sentence } = strings.voice;
      this.#passages.push(words === link || words === formula || words === picture ? sentence(words) : words);
    }
  }

  /** Goes over the text once from its beginning to its end, whatever stands in it. */
  #html(html: string): void {
    let from = 0;
    for (let open = html.indexOf("<"); open >= 0; open = html.indexOf("<", from)) {
      this.#add(decoded(html.slice(from, open)));
      const name = /^<\/?([a-z][a-z\d]{0,20})/i.exec(html.slice(open, open + 24))?.[1]?.toLowerCase();
      const comment = html.startsWith("<!--", open);
      if (!name && !comment) {
        this.#add("<");
        from = open + 1;
        continue;
      }
      const end = comment ? html.indexOf("-->", open + 4) + 2 : endOfTag(html, open);
      // What is never closed goes on to the end, as in a browser.
      if (end <= open) return;
      from = end + 1;
      if (name) this.#tag(name, html.slice(open, end));
    }
    this.#add(decoded(html.slice(from)));
  }

  /** `tag` is the whole tag without the bracket at its end. */
  #tag(name: string, tag: string): void {
    const closes = tag.startsWith("</");
    if (this.#hidden !== null) {
      if (closes && name === this.#hidden) this.#hidden = null;
    } else if (notDrawn.has(name)) {
      if (!closes && !(tag.endsWith("/") && (name === "svg" || name === "math"))) this.#hidden = name;
    } else if (name === "img") this.#add(descriptionOf(tag) || strings.voice.picture);
    else if (name === "br") this.#add(this.#code ? "\n" : " ");
    else if (name === "pre") {
      this.#end();
      this.#code = !closes;
    } else if (!inLine.has(name) && !this.#code) this.#end();
  }
}

/** Where a tag ends. A bracket between quotes does not end it. -1 when nothing does. */
function endOfTag(html: string, open: number): number {
  let quote = "";
  for (let at = open + 1; at < html.length; at++) {
    const character = html.charAt(at);
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === ">") return at;
    else if (character === '"' || character === "'") quote = character;
  }
  return -1;
}

/** What an `<img>` says about its picture. */
function descriptionOf(tag: string): string {
  const [, double, single, bare] = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'/]+))/i.exec(tag) ?? [];
  return decoded(double ?? single ?? bare ?? "").trim();
}

const linesOf = (text: string): number => {
  const written = text.endsWith("\n") ? text.slice(0, -1) : text;
  return written === "" ? 0 : written.split("\n").length;
};

function tableWords({ header, rows }: Tokens.Table): string[] {
  if (rows.length === 0 || rows.length > smallTable || header.length > smallTable) return [strings.voice.table(rows.length)];
  const names = header.map(cellWords);
  return rows.flatMap((row) => {
    const cells = row.map(cellWords).flatMap((cell, column) => (cell ? [names[column] ? `${names[column]}: ${cell}` : cell] : [])).join(", ");
    return cells ? [/[.!?]$/.test(cells) ? cells : strings.voice.sentence(cells)] : [];
  });
}
/** A cell stands inside a sentence, so the full stop at its end is left out. */
function cellWords({ tokens }: Tokens.TableCell): string {
  const words = new Words();
  words.read(tokens);
  return words.finished().join(" ").replace(/([^.])\.$/, "$1");
}

/** The word, or what is said in its place when it is an address. The mark behind it stays. */
function withoutAddress(word: string): string {
  if (!word.includes("://") && !(word.startsWith("www.") && word.length > 4)) return word;
  const last = word.charAt(word.length - 1);
  return ".,;:!?)".includes(last) ? strings.voice.link + last : strings.voice.link;
}

const characters: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", euro: "\u20AC", copy: "\u00A9", times: "\u00D7", rarr: "\u2192", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß" };
/** The characters that HTML names, such as `&amp;`. One that is not known stays as it is written. */
const decoded = (text: string): string => text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-zA-Z]{2,31}));/g, (written, decimal?: string, hex?: string, name?: string) => {
  if (name) return Object.hasOwn(characters, name) ? (characters[name] ?? written) : written;
  const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : written;
});

/** Kept, because making one takes longer than reading a short passage. Not every browser can find sentences. */
let segmenter: Intl.Segmenter | undefined;

function sentencesOf(text: string): string[] {
  if ("Segmenter" in Intl) segmenter ??= new Intl.Segmenter(undefined, { granularity: "sentence" });
  if (segmenter) return Array.from(segmenter.segment(text), ({ segment }) => segment.trim()).filter((sentence) => sentence !== "");
  const sentences: string[] = [];
  let from = 0;
  for (let at = 1; at < text.length; at++) {
    if (text.charAt(at) !== " " || !".!?".includes(text.charAt(at - 1))) continue;
    sentences.push(text.slice(from, at));
    from = at + 1;
  }
  sentences.push(text.slice(from));
  return sentences.filter((sentence) => sentence !== "");
}

function shortened(sentence: string): string[] {
  const parts: string[] = [];
  let from = 0;
  while (sentence.length - from > longest) {
    const space = sentence.slice(from, from + longest + 1).lastIndexOf(" ");
    let end = space > 0 ? from + space : from + longest;
    // A character that takes two places is not cut in the middle.
    if (space <= 0 && (sentence.codePointAt(end - 1) ?? 0) > 0xffff) end--;
    parts.push(sentence.slice(from, end));
    from = space > 0 ? end + 1 : end;
  }
  parts.push(sentence.slice(from));
  return parts;
}

const commonWords: Record<string, ReadonlySet<string>> = Object.fromEntries(Object.entries({
  de: "der die das den dem ein eine einen und oder aber ist sind war nicht noch auch ich du wir ihr sie es mit von zu im auf für dass wenn wie habe hat haben wird werden kann",
  en: "the a an and or but is are was were not this that these it you your they we have has can will would of to in for with from if when there",
  fr: "le la les un une des du et ou mais est sont pas ne ce cette ces je il elle nous vous ils dans pour avec sur que qui au aux être plus",
  es: "el la los las un una unos y o pero es son está están no este esta estos yo se que en por para con del al como más muy hay lo",
  it: "il lo la gli le un una e o ma è sono non questo questa che di del della dei nel nella per con alla come più anche si ho ha",
  pt: "o a os as um uma e ou mas é são não este esta isso eu você que em no na do da dos das para por com ao mais também se",
  nl: "de het een en of maar is zijn was niet nog ook dit dat deze ik je jij wij we van voor met op aan als hebben heb heeft wordt worden kan naar",
  pl: "i w z na do nie jest są to ten ta te że się jak ale lub oraz dla przez po od tak co czy był była może tym jego",
  sv: "och att det den är var inte en ett jag du vi ni de som på av för med till om men eller har hade kan ska från också detta",
}).map(([language, words]) => [language, new Set(words.split(" "))]));
const fewestHits = 3;

/** The language of a text by its common words, or null when they do not say it clearly. */
export function guessLanguage(text: string): string | null {
  const hits = new Map(Object.keys(commonWords).map((language) => [language, 0]));
  for (const [word] of text.normalize("NFC").toLowerCase().matchAll(/\p{L}+/gu)) {
    for (const [language, words] of Object.entries(commonWords)) if (words.has(word)) hits.set(language, (hits.get(language) ?? 0) + 1);
  }
  const [first, second] = [...hits].sort((a, b) => b[1] - a[1]);
  return first && first[1] >= fewestHits && first[1] >= 2 * (second?.[1] ?? 0) ? first[0] : null;
}
