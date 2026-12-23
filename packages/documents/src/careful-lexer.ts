import { Lexer, type MarkedOptions, type Token, Tokenizer, type Tokens } from "marked";
import { CountedPattern, workOn } from "./passage-work.ts";

/**
 * Reads Markdown with a limit on the work. A reply can repeat text that was written to keep the reader busy: some marks make
 * the library go over the same text again and again. The limits count characters and never time, so a text is drawn the same
 * on every computer. What goes past a limit becomes a `plain` token, which is shown as it was written.
 */

/** Text that is shown as it was written. */
export type PlainToken = Tokens.Generic & { type: "plain"; raw: string; text: string };
export const plainToken = (text: string): PlainToken => ({ type: "plain", raw: text, text });

export const limits = {
  /** Lists and quotes inside each other. */
  blockDepth: 24,
  /** Emphasis and links inside each other. */
  inlineDepth: 24,
  /** Characters of lists and quotes that are read, counted again each time they are read again. */
  blockWork: 2_000_000,
  /** For each line: its characters times the marks of lists and quotes it begins with. */
  lineWork: 1_000_000,
  /** For each line of an entry of a list that has no empty line: the characters of the entry before it, times the marks its first line begins with. */
  listWork: 400_000_000,
  /** Characters up to the next empty line, counted for each block that may be a paragraph or a table there. */
  lookingAhead: 20_000_000,
  /** Characters up to the next empty line, counted for each quote that begins there. */
  quoteWork: 40_000_000,
  /** For one passage, see `passage-work.ts`. */
  passageWork: 30_000_000,
  /** The same for all passages together. */
  allPassagesWork: 100_000_000,
  /** Cells that a table does not write but that would be drawn, because its first row has more. */
  missingCells: 20_000,
  /** Characters of addresses and titles that are written once and drawn for every link that names them. */
  repeatedAddresses: 1_000_000,
  /** Characters of one formula, and of all. Drawn, a formula is more than a hundred times as long as its source. */
  formula: 5_000,
  allFormulas: 50_000,
};

class TooMuch extends Error {}
class PassageTooMuch extends Error {}

/** What was used of the limits so far. Texts that belong together, such as the slides of one presentation, share one, or each would have the limits anew. */
export class Work {
  lines = 0;
  lists = 0;
  blocks = 0;
  lookedAhead = 0;
  quotes = 0;
  passages = 0;
  missingCells = 0;
  repeated = 0;
  formulas = 0;
}

/** For each pattern where it was found last, counted from the end of the text, which stays the same while the beginning is taken away. */
type Found = Map<RegExp, { from: number; at: number | null }>;

/** The beginning of the text in which the lines do not begin with too many marks of lists and quotes. */
function readableLines(source: string, work: Work): string {
  let list = -1, indent = 0, depth = 0;
  for (let from = 0; from < source.length; ) {
    const end = source.indexOf("\n", from), next = end < 0 ? source.length : end + 1;
    let markers = 0, first = from, at = from;
    while (" \t".includes(source.charAt(first)) && first < next) first++;
    for (; at < next; at++) {
      const character = source.charAt(at);
      // Without a blank behind it, it is only a sign, as in a line of dashes.
      if (character === ">" || ("-+*.)".includes(character) && /\s/.test(source.charAt(at + 1)))) markers++;
      else if (!" \t0123456789".includes(character)) break;
    }
    if (markers > 0 && (list < 0 || first - from <= indent)) {
      list = from;
      indent = first - from;
      depth = markers;
    } else if (source.charAt(at) === "\n" && markers === 0) list = -1;
    work.lines += markers * (next - from);
    if (list >= 0) work.lists += (from - list) * depth;
    if (work.lines > limits.lineWork || work.lists > limits.listWork) return source.slice(0, from);
    from = next;
  }
  return source;
}

const emptyLine = /\n[ \t]*\n/g;

/** In how many parts a mark divides a text. */
function partsOf(text: string, mark: string): number {
  let parts = 1;
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) parts++;
  return parts;
}

export class CarefulTokenizer extends Tokenizer {
  /** The library first finds all lines that may belong to a quote, and then may keep only the first of them. */
  override blockquote(source: string): Tokens.Blockquote | undefined {
    if (this.rules.other.blockquoteStart.test(source)) careful(this).workOnQuote(source);
    return super.blockquote(source);
  }

  /** Each row is filled up to the length of the first, which can make a huge page of a short text. */
  override table(source: string): Tokens.Table | undefined {
    careful(this).lookAhead(source);
    const [raw = "", header = "", , body = ""] = this.rules.block.table.exec(source) ?? [];
    const columns = partsOf(header, "|");
    // So few cannot make much of a short row.
    if (columns <= 4) return super.table(source);
    const written = partsOf(raw, "|"), drawn = columns * partsOf(body, "\n");
    if (drawn > 2 * written && !careful(this).fillsCells(drawn - written)) return { ...plainToken(raw.trimEnd()), raw } as never;
    return super.table(source);
  }

  /** An address is written once and drawn at every link that names it. */
  override reflink(source: string, links: Parameters<Tokenizer["reflink"]>[1]): ReturnType<Tokenizer["reflink"]> {
    const token = super.reflink(source, links);
    if (token?.type !== "link" && token?.type !== "image") return token;
    const { href, title, raw } = token as Tokens.Link | Tokens.Image;
    return careful(this).repeats(href.length + (title?.length ?? 0)) ? token : (plainToken(raw) as never);
  }
}
const careful = (tokenizer: Tokenizer): CarefulLexer => tokenizer.lexer as CarefulLexer;

export class CarefulLexer extends Lexer {
  #found: Found = new Map();
  #blockDepth = 0;
  #inlineDepth = 0;
  #passageWork = 0;
  readonly #work: Work;
  /** What is left of the whole text at the block that is being read. */
  #rest = "";

  constructor(options: MarkedOptions, work = new Work()) {
    super(options);
    this.#work = work;
    const { rules } = this.tokenizer, count = (work: number): void => this.#workOnPassage(work);
    const { emStrongLDelim, emStrongRDelimAst, emStrongRDelimUnd, delRDelim } = rules.inline;
    this.tokenizer.rules = {
      ...rules,
      inline: {
        ...rules.inline,
        // The library goes along each row of marks for each mark in it.
        emStrongLDelim: new CountedPattern(emStrongLDelim, 20, count),
        emStrongRDelimAst: new CountedPattern(emStrongRDelimAst, 5, count),
        emStrongRDelimUnd: new CountedPattern(emStrongRDelimUnd, 5, count),
        delRDelim: new CountedPattern(delRDelim, 5, count),
      },
    };
  }

  read(text: string): Token[] {
    const source = text.replace(/\r\n|\r/g, "\n");
    const readable = readableLines(source, this.#work);
    let rest = source.slice(readable.length);
    try {
      this.blockTokens(readable, this.tokens);
    } catch (error) {
      if (!(error instanceof TooMuch)) throw error;
      rest = this.#rest + rest;
    }
    if (rest.trim()) this.tokens.push(plainToken(rest.trimEnd()));
    for (const { src, tokens } of this.inlineQueue) {
      this.state.inRawBlock = false;
      this.inlineTokens(src, tokens);
    }
    this.inlineQueue = [];
    return this.tokens;
  }

  /** Called before each block. */
  atBlock(source: string, before: Token | undefined): void {
    if (this.#blockDepth === 1) this.#rest = source;
    // The library may join what comes to the paragraph before it, and then it copies all of it.
    if (before?.type === "paragraph" || before?.type === "text") this.#look(before.raw.length / 4);
  }

  override blockTokens(source: string, tokens: Token[] = [], clipped = false): never {
    if (this.#blockDepth > 0) this.workOnBlocks(source.length + 20);
    if (this.#blockDepth > limits.blockDepth) {
      tokens.push(plainToken(source));
      return tokens as never;
    }
    const found = this.#found;
    this.#found = new Map();
    this.#blockDepth++;
    const read = super.blockTokens(source, tokens, clipped);
    this.#blockDepth--;
    this.#found = found;
    return read as never;
  }

  workOnBlocks(characters: number): void {
    this.#work.blocks += characters;
    if (this.#work.blocks > limits.blockWork) throw new TooMuch();
  }

  lookAhead(source: string): void {
    const end = this.next(emptyLine, source, 0);
    this.#look(end < 0 ? source.length : end);
  }

  workOnQuote(source: string): void {
    const end = this.next(emptyLine, source, 0);
    this.#work.quotes += end < 0 ? source.length : end;
    if (this.#work.quotes > limits.quoteWork) throw new TooMuch();
  }

  #look(characters: number): void {
    this.#work.lookedAhead += characters;
    if (this.#work.lookedAhead > limits.lookingAhead) throw new TooMuch();
  }

  override inlineTokens(source: string, tokens: Token[] = []): Token[] {
    if (this.#inlineDepth > 0) return this.#readPassage(source, tokens);
    const before = tokens.length;
    this.#passageWork = 0;
    try {
      return this.#readPassage(source, tokens);
    } catch (error) {
      if (!(error instanceof PassageTooMuch)) throw error;
      this.state.inLink = false;
      this.state.linkEmitted = false;
      this.state.inRawBlock = false;
      tokens.length = before;
      tokens.push(plainToken(source));
      return tokens;
    }
  }

  #readPassage(source: string, tokens: Token[]): Token[] {
    if (this.#inlineDepth > limits.inlineDepth) {
      tokens.push(plainToken(source));
      return tokens;
    }
    // Counting takes time as well, so it stops where nothing is left.
    this.#workOnPassage(workOn(source, Math.min(limits.passageWork, limits.allPassagesWork - this.#work.passages)));
    const found = this.#found;
    this.#found = new Map();
    this.#inlineDepth++;
    try {
      return super.inlineTokens(source, tokens);
    } finally {
      this.#inlineDepth--;
      this.#found = found;
    }
  }

  #workOnPassage(work: number): void {
    this.#passageWork += work;
    this.#work.passages += work;
    if (this.#passageWork > limits.passageWork || this.#work.passages > limits.allPassagesWork) throw new PassageTooMuch();
  }

  /** Whether a table may be drawn with so many cells that it does not write. */
  fillsCells(missing: number): boolean {
    if (this.#work.missingCells + missing > limits.missingCells) return false;
    this.#work.missingCells += missing;
    return true;
  }

  /** Whether an address of so many characters may be drawn once more. */
  repeats(characters: number): boolean {
    if (this.#work.repeated + characters > limits.repeatedAddresses) return false;
    this.#work.repeated += characters;
    return true;
  }

  /** Whether a formula of so many characters may be drawn. */
  drawsFormula(characters: number): boolean {
    if (characters > limits.formula || this.#work.formulas + characters > limits.allFormulas) return false;
    this.#work.formulas += characters;
    return true;
  }

  /**
   * The first place at or after `from` where the pattern, which needs the flag `g`, stands in the text that is being read, or -1.
   * `source` is what is left of that text. Each part of it is searched only once, however often this is asked.
   */
  next(pattern: RegExp, source: string, from: number): number {
    const start = source.length - from, known = this.#found.get(pattern);
    if (known && known.from >= start && (known.at === null || known.at <= start)) return known.at === null ? -1 : source.length - known.at;
    pattern.lastIndex = from;
    const at = pattern.exec(source)?.index;
    this.#found.set(pattern, { from: start, at: at === undefined ? null : source.length - at });
    return at ?? -1;
  }
}
