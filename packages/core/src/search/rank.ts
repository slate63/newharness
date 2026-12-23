const stop = new Set("a an and are as at be by can do does for from has have how i if in into is it its me my of on or our please that the their them then there this to use using was we what when which will with you your".split(" "));

/** Two letters that are written out as a whole sentence each. A page full of them would grow to many times its size and keep the server busy. */
const sentenceLetters = /[\ufdfa\ufdfb]/g;
export const terms = (text: string): string[] => wordsIn(text).map(stem);
/** The words of a text as they stand there, without those that say nothing. */
function wordsIn(text: string): string[] {
  return (text.replace(sentenceLetters, " ").toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 1 && !stop.has(word));
}
/** Counts each word as the longest wanted term it is, or that it begins with when the term has so many letters. */
function countedAs(wanted: readonly string[], begins: number): (word: string) => string {
  const longestFirst = wanted.toSorted((a, b) => b.length - a.length), known = new Map<string, string>();
  return (word) => {
    let counted = known.get(word);
    if (counted === undefined) {
      const own = stem(word);
      known.set(word, (counted = longestFirst.find((term) => term === own || (term.length >= begins && word.startsWith(term))) ?? own));
    }
    return counted;
  };
}
/** Takes off common endings. A word that is nothing but an ending, such as one half of a word broken at a line end, stays. */
function stem(word: string): string { return withoutEnding(word) || word; }
function withoutEnding(word: string): string {
  if (word.length < 5) return word.replace(/s$/, "");
  return word.replace(/(ations?|ings?|edly|ed|ies|es|s|ly|ment|ments|er|ers)$/, "");
}

/**
 * BM25 over texts held in memory. `all` describes the larger set the texts were picked from, if they were. With `begins`, a word that begins with a
 * term of at least so many letters counts as that term.
 */
export function lexicalScores(query: string, documents: readonly string[], all?: { count: number; frequency: ReadonlyMap<string, number> }, begins?: number): number[] {
  const wanted = [...new Set(terms(query))];
  const count = begins === undefined ? stem : countedAs(wanted, begins);
  const bags = documents.map((text) => wordsIn(text).map(count));
  const average = bags.reduce((sum, bag) => sum + bag.length, 0) / (bags.length || 1) || 1;
  const total = all?.count ?? bags.length;
  const frequency = all?.frequency ?? new Map(wanted.map((word) => [word, bags.filter((bag) => bag.includes(word)).length]));
  return bags.map((bag) => wanted.reduce((score, word) => {
    const times = bag.filter((entry) => entry === word).length;
    if (!times) return score;
    const seen = frequency.get(word) ?? 0;
    const rarity = Math.log(1 + (total - seen + 0.5) / (seen + 0.5));
    return score + (rarity * times * 2.2) / (times + 1.2 * (0.25 + (0.75 * bag.length) / average));
  }, 0));
}
/** What a word that stands in only one of so many texts is worth. */
const rarest = (count: number): number => Math.log(1 + (count - 0.5) / 1.5);
/** A lowest score chosen with six texts at hand, for another number of them. A match says less among many, while its score rises. */
export const lowestScore = (withSix: number, count: number): number => withSix * Math.max(1, rarest(count) / rarest(6));

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0; let left = 0; let right = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] ?? 0; const y = b[i] ?? 0; dot += x * y; left += x * x; right += y * y; }
  return left && right ? dot / Math.sqrt(left * right) : 0;
}

/** Merges rankings by position, so scores on different scales can be combined. */
export function mergeRankings(rankings: readonly (readonly number[])[], count: number): number[] {
  const points = new Map<number, number>();
  for (const ranking of rankings) ranking.forEach((item, place) => points.set(item, (points.get(item) ?? 0) + 1 / (60 + place)));
  return [...points].sort((a, b) => b[1] - a[1]).slice(0, count).map(([item]) => item);
}
export const rankByScore = (scores: readonly number[]): number[] => scores.map((score, index) => ({ score, index })).filter((e) => e.score > 0).sort((a, b) => b.score - a.score).map((e) => e.index);
