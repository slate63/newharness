/** Text as search compares it: small letters, no accents. */
export const fold = (text: string): string => text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
export const wordsOf = (folded: string): string[] => folded.match(/[\p{L}\p{N}]+/gu) ?? [];

/** The most a word set may hold, below PostgreSQL's limit of one megabyte. Only a text with tens of thousands of different words is cut. */
const mostBytes = 500_000;
const longestWord = 200;
/** Different words with spaces between, for `array_to_tsvector(string_to_array(?, ' '))`. */
export function wordSet(words: Iterable<string>): string {
  const kept: string[] = [];
  let bytes = 0;
  for (const word of new Set([...words].map((entry) => entry.slice(0, longestWord)))) {
    if (!word) continue;
    bytes += Buffer.byteLength(word) + 8;
    if (bytes > mostBytes) break;
    kept.push(word);
  }
  return kept.join(" ");
}
/** One word of a `tsquery`. Words hold only letters and digits, so there is nothing to escape. */
export const queryWord = (word: string, start = false): string => `'${word.slice(0, longestWord)}'${start ? ":*" : ""}`;

/** Where a place in the folded text is in the text itself. Folding can change the length: one Korean syllable becomes two or three letters. */
export function unfoldedPlace(text: string, place: number): number {
  let folded = 0;
  let at = 0;
  for (const character of text) {
    if (folded >= place) break;
    folded += fold(character).length;
    at += character.length;
  }
  return at;
}
/** The part of a text around a place in it. */
export function excerpt(text: string, at: number, length = 160): string {
  const from = Math.max(0, at - Math.floor(length / 3));
  const cut = text.slice(from, from + length).replace(/\s+/g, " ").trim();
  return `${from > 0 ? "…" : ""}${cut}${from + length < text.length ? "…" : ""}`;
}
