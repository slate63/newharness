import { type Piece, shownLines } from "./pieces.ts";

export type Seriousness = "high" | "medium" | "low";
/** What a model says is wrong: the line, that line's text as it copied it, and one sentence. */
export type Claim = { line: number; quote: string; problem: string; seriousness: Seriousness };

/** So many lines a model may be off when it names a line, and so far from a changed line a finding may stand. */
const near = 3;
const rank: Record<Seriousness, number> = { high: 3, medium: 2, low: 1 };

const plain = (text: string): string => text.trim().replace(/\s+/g, " ");
/** What of a quote is looked for: its first line that says something. */
const sought = (quote: string): string => plain(quote.split("\n").find((line) => line.trim() !== "") ?? "");

/**
 * The line a claim is really about, or nothing when the claim is to be dropped. Its quote has to stand within three lines of the line it names,
 * and that place has to be a changed line or within three lines of one. A model invents quotes and lines; this is what tells.
 */
export function placeOf(claim: Claim, piece: Piece): number | undefined {
  const quote = sought(claim.quote);
  if (quote === "" || !Number.isInteger(claim.line)) return undefined;
  // Some models copy the number and the sign in front of the line along with it.
  const bare = plain(quote.replace(/^\d*\s*[+-]\s+/, ""));
  const lines = shownLines(piece);
  for (let off = 0; off <= near; off += 1) {
    for (const line of off === 0 ? [claim.line] : [claim.line - off, claim.line + off]) {
      const text = lines.get(line);
      if (text === undefined) continue;
      const there = plain(text);
      if (!there.includes(quote) && (bare === "" || !there.includes(bare))) continue;
      if (piece.changed.some((changed) => Math.abs(changed - line) <= near)) return line;
    }
  }
  return undefined;
}

function alike(a: string, b: string): boolean {
  const [one, other] = [sought(a), sought(b)];
  return one !== "" && other !== "" && (one.includes(other) || other.includes(one));
}

/** Claims of one file about the same place become one: within three lines and with quotes that are alike. The more serious one stays, of two equal ones the first. */
export function joinClaims(claims: Claim[]): Claim[] {
  const kept: Claim[] = [];
  for (const claim of claims) {
    const at = kept.findIndex((other) => Math.abs(other.line - claim.line) <= near && alike(other.quote, claim.quote));
    const there = kept[at];
    if (!there) kept.push(claim);
    else if (rank[claim.seriousness] > rank[there.seriousness]) kept[at] = claim;
  }
  return kept;
}

/** One step down, for a claim that a second look was unsure of. Below low it is set aside. Nothing goes up. */
export function lower(seriousness: Seriousness): "medium" | "low" | "set-aside" {
  return seriousness === "high" ? "medium" : seriousness === "medium" ? "low" : "set-aside";
}
