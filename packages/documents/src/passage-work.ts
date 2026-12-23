/**
 * What it costs to read one passage. The library looks for the end of a link, a tag, a piece of code or an address from each place
 * where one may begin. Where that end is near, this costs nothing worth counting; where it is far or missing, the library goes
 * over the same text again and again. The unit is one character that is looked at.
 */

/** What does not belong to a bare address when it stands at its end. The library takes it away one by one and reads the address again each time. */
const addressEnds = /(?:[?!.,:;*_'"~)]|&[a-zA-Z0-9]+;)+/g;
const addressStart = /(?:https?|ftp):\/\/|www\.|(?:mailto|xmpp):/iy;
const addressStop = /[\s<]/g;
const blank = /\s/;

/** A text in which a mark is looked for from places that only move forward, so that all searches together go over it once for each mark. */
class Ahead {
  readonly #text: string;
  readonly #found = new Map<string, number>();
  constructor(text: string) { this.#text = text; }

  /** Where the mark stands at or after `from`, or the end of the text. */
  next(mark: string, from: number): number {
    const known = this.#found.get(mark);
    if (known !== undefined && known >= from) return known;
    const at = this.#text.indexOf(mark, from), found = at < 0 ? this.#text.length : at;
    this.#found.set(mark, found);
    return found;
  }
}

/** For each row of backticks, how far it is to the end of the next row that is as long, or to the end of the text. */
function codeReaches(text: string): Map<number, number> {
  const reaches = new Map<number, number>(), later = new Map<number, number>();
  for (let end = text.lastIndexOf("`"); end >= 0; ) {
    let start = end;
    while (start > 0 && text.charAt(start - 1) === "`") start--;
    const length = end - start + 1;
    const reach = (size: number): number => (later.get(size) ?? text.length) - start;
    // Behind a backslash the first of them may be only a sign.
    reaches.set(start, reach(length) + (text.charAt(start - 1) === "\\" ? reach(length - 1) : 0) + length);
    later.set(length, end + 1);
    end = start > 0 ? text.lastIndexOf("`", start - 1) : -1;
  }
  return reaches;
}

function tagReach(text: string, start: number, ahead: Ahead): number {
  const first = text.charAt(start + 1);
  if (first === "?") return ahead.next("?>", start) - start;
  if (first === "!") return ahead.next(text.startsWith("<!--", start) ? "-->" : text.startsWith("<![", start) ? "]]>" : ">", start) - start;
  if (first !== "/" && !/[a-z]/i.test(first)) return 1;
  let at = start + 1, before = "";
  for (; at < text.length; at++) {
    const character = text.charAt(at);
    if (character === "<" || character === ">") break;
    if (character === '"' || character === "'") {
      if (before !== "=") break;
      const close = text.indexOf(character, at + 1);
      if (close < 0) return text.length - start;
      at = close;
    }
    if (!blank.test(character)) before = character;
  }
  return at - start;
}

/** Behind the round bracket that opens an address. */
function destinationEnd(text: string, start: number): number {
  let depth = 0, at = start;
  while (blank.test(text.charAt(at))) at++;
  if (text.charAt(at) === "<") while (at < text.length && !">\n".includes(text.charAt(at))) at++;
  for (; at < text.length; at++) {
    const character = text.charAt(at);
    if (character === "\\") at++;
    else if (character === "(" && ++depth > 4) break;
    else if (character === ")" && --depth < 0) break;
    else if ((character === '"' || character === "'") && blank.test(text.charAt(at - 1))) {
      const close = text.indexOf(character, at + 1);
      if (close < 0) return text.length;
      at = close;
    }
  }
  return at;
}

/** What it costs to look for a link that begins with this square bracket. */
function linkWork(text: string, start: number): number {
  let depth = 0, again = 0, at = start + 1;
  for (; at < text.length; at++) {
    const character = text.charAt(at);
    if (character === "\\") at++;
    else if (character === "[" && ++depth > 2) break;
    else if (character === "]" && --depth < 0) break;
    else if (character === "<" || character === "`") again++;
    if (character === "`" && depth === 0) {
      while (text.charAt(at + 1) === "`") at++;
      const close = text.indexOf("`", at + 1);
      if (close < 0) return (8 + again) * (text.length - start);
      at = close;
      while (text.charAt(at + 1) === "`") at++;
    }
  }
  const label = Math.min(at, text.length) - start;
  let rest = 0;
  if (depth < 0 && text.charAt(at + 1) === "(") rest = destinationEnd(text, at + 2) - at;
  else if (depth < 0 && text.charAt(at + 1) === "[") {
    for (rest = 2; at + rest < text.length && !"[]".includes(text.charAt(at + rest)); rest++) if (text.charAt(at + rest) === "\\") rest++;
  }
  return (8 + again) * label + 8 * rest;
}

function addressWork(text: string, start: number, stops: Stops): number {
  addressStart.lastIndex = start;
  if (!addressStart.test(text)) return 0;
  const { end, ends } = stops.at(text, start);
  return (end - start) * (4 + ends / 2);
}

/** Where the addresses end that are being read, and the longest row in them that does not belong to an address at its end. */
class Stops {
  #end = -1;
  #ends = 0;
  at(text: string, start: number): { end: number; ends: number } {
    if (start >= this.#end) {
      addressStop.lastIndex = start;
      this.#end = addressStop.exec(text)?.index ?? text.length;
      this.#ends = 0;
      for (const [row] of text.slice(start, this.#end).matchAll(addressEnds)) this.#ends = Math.max(this.#ends, row.length);
    }
    return { end: this.#end, ends: this.#ends };
  }
}

/** What it costs to read a passage, without its marks of emphasis. Stops counting when it is more than `limit`. */
export function workOn(text: string, limit: number): number {
  const ahead = new Ahead(text), codes = codeReaches(text), stops = new Stops();
  let work = text.length, blanks = 0;
  for (let at = 0; at < text.length && work <= limit; at++) {
    const character = text.charAt(at);
    if (blank.test(character)) {
      work += 2 * blanks++;
      continue;
    }
    blanks = 0;
    if (character === "`") work += 3 * (codes.get(at) ?? 0);
    else if (character === "<") work += 3 * tagReach(text, at, ahead);
    else if (character === "[") work += linkWork(text, at);
    else if ("hHfFwWmMxX".includes(character)) work += addressWork(text, at, stops);
  }
  return work;
}

/** A pattern that tells how much it is used. Marks of emphasis are searched with it, and how often depends on all marks behind them. */
export class CountedPattern extends RegExp {
  readonly #count: (work: number) => void;
  readonly #each: number;
  /** `each` is what a character of a match costs. */
  constructor(pattern: RegExp, each: number, count: (work: number) => void) {
    super(pattern);
    this.#count = count;
    this.#each = each;
  }
  override exec(text: string): RegExpExecArray | null {
    const from = this.global ? this.lastIndex : 0, match = super.exec(text);
    const passed = !this.global ? 0 : (match?.index ?? text.length) - from;
    this.#count(60 + 10 * passed + this.#each * (match?.[0].length ?? 0));
    return match;
  }
}
