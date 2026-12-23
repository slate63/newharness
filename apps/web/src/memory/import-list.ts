import type { MemoryDraft } from "@newharness/protocol";

export const longest = 500;
const longestPiece = 2000, prose = 200;

export type Line = MemoryDraft & { key: number; ticked: boolean };
const lineOf = (draft: MemoryDraft, key: number): Line => ({ ...draft, key, ticked: draft.state === "new" });
export const linesOf = (drafts: readonly MemoryDraft[]): Line[] => drafts.map(lineOf);

export const canTick = (line: Line): boolean => line.state !== "secret" && line.state !== "long";
export const ticked = (lines: readonly Line[]): Line[] => lines.filter((line) => line.ticked);
export const tickedAll = (lines: readonly Line[], on: boolean): Line[] => lines.map((line) => ({ ...line, ticked: on && canTick(line) }));

/** A line with another text. The server looks at it again when it is kept. */
export function edited(line: Line, given: string): Line {
  const text = given.trim();
  if (!text || text === line.text || line.state === "secret") return line;
  if (text.length > longest) return { ...line, text, state: "long", ticked: false };
  // What the person changed is no longer the line that was held against it. Only an instruction is still for them to tick.
  if (line.state === "new" || line.state === "instruction") return { ...line, text };
  return { ...line, text, state: "new", ticked: true };
}

const plain = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
const wording = (text: string): string => plain(text).replace(/[.!?]+$/, "");
/** Puts facts below the lines, without those that stand there already. */
export function added(lines: readonly Line[], facts: readonly MemoryDraft[]): Line[] {
  const there = new Set(lines.map((line) => wording(line.text)));
  const all = [...lines];
  let key = Math.max(-1, ...lines.map((line) => line.key));
  for (const fact of facts) {
    if (there.has(wording(fact.text))) continue;
    there.add(wording(fact.text));
    all.push(lineOf(fact, ++key));
  }
  return all;
}
/** Takes the ticks from lines that stand in a text whose facts were taken out, so that nothing is kept twice. `before`: the first keys, which were read from it. */
export function withoutSplit(lines: readonly Line[], text: string, before: number): Line[] {
  const split = plain(text), facts = new Set(lines.filter((line) => line.key >= before).map((line) => wording(line.text)));
  return lines.map((line) => (line.key < before && line.ticked && (line.text.length > prose || /[.!?…]\s|[。！？]./.test(line.text)) && split.includes(plain(line.text)) && !facts.has(wording(line.text)) ? { ...line, ticked: false } : line));
}

const mark = /^(?:[-*+]\s|\d{1,3}[.)]\s|•|\[[ xX]\]\s)/;
/** Whether a text holds more than a list: a paragraph that no list mark begins. */
export function hasProse(text: string): boolean {
  if (/^\s*[[{]/.test(text) && isJson(text)) return false;
  let length = 0, marked = false, last = "";
  for (const raw of text.split(/\r\n|[\n\r]/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("```")) { length = 0; marked = false; last = ""; continue; }
    // A line goes on in the next one when it was broken to fit a width.
    const goesOn = last.length >= 40 && !/[.!?…:]$/.test(last);
    if (mark.test(line)) { marked = true; length = 0; }
    else if (!goesOn && !(marked && /^\s/.test(raw))) { marked = false; length = 0; }
    length += line.length + 1;
    if (!marked && length > prose) return true;
    last = line;
  }
  return false;
}
function isJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

/** A text in pieces for a model, cut where a paragraph or a sentence ends. Together they are the whole text. */
export function piecesOf(text: string): string[] {
  const pieces: string[] = [];
  let at = 0;
  while (at < text.length) {
    const room = text.slice(at, at + longestPiece);
    let cut = room.length;
    if (at + cut < text.length) {
      const ends = [/\n[^\S\n]*\n\s*/g, /[.!?…]["'”’»)\]]?\s+|[。！？]/g, /\s+/g].map((end) => { let last = 0; for (const found of room.matchAll(end)) last = found.index + found[0].length; return last; });
      // A paragraph's end near the beginning would make many small pieces.
      cut = ends.find((end, index) => end > (index ? 0 : longestPiece / 4)) ?? cut;
      if (/[\uD800-\uDBFF]/.test(room[cut - 1] as string)) cut--;
    }
    pieces.push(text.slice(at, at + cut));
    at += cut;
  }
  return pieces;
}
