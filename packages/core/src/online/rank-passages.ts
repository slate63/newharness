import { quoteOutside } from "../conversation/source.ts";
import { splitPassages } from "../projects/projects.ts";
import { lexicalScores } from "../search/rank.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { firstOf } from "./characters.ts";
import { within } from "./fetch-page.ts";

export type Passage = { number: number; text: string };
const mostByMeaning = 40, msForMeaning = 5000;
/** What stands between two passages of a page that are shown together. It counts as part of the room. */
export const between = "\n…\n";

/** What a text takes inside a source, where signs that could close it are written out. */
const size = (text: string) => quoteOutside(text).length;
/** The beginning of a text that takes at most so many characters inside a source. */
function cut(text: string, most: number): string {
  let kept = text;
  for (let length = text.length; size(kept) > most;) {
    length -= Math.max(1, size(kept) - most);
    if (length <= 0) return "";
    kept = `${firstOf(text, length).trimEnd()} …`;
  }
  return kept;
}

/**
 * The passages of these pages that say most about the words, for a room in characters. Something of every page is among them, cut short where it
 * has to be. They come in the order of the pages, and in each page as they stand there. `signal` is that of the reply.
 */
export async function bestPassages(services: Pick<Services, "skills">, space: UserSpace, query: string, pages: readonly Passage[], room: number, signal?: AbortSignal): Promise<Passage[]> {
  const all = pages.flatMap(({ number, text }) => splitPassages(text).map((passage, place) => ({ number, place, ...passage })));
  const words = ({ heading, text }: (typeof all)[number]) => (text.includes(heading) ? text : `${heading}\n${text}`);
  const scores = lexicalScores(query, all.map(words));
  // Where no word is found, what stands first in each page goes first.
  const byWords = all.map((passage, index) => ({ passage, score: scores[index] as number })).sort((a, b) => b.score - a.score || a.passage.place - b.passage.place).map(({ passage }) => passage);
  const best = byWords.slice(0, mostByMeaning);
  // The one ranking of the app by words, and by meaning where there is a model for that. A slow or broken one is not waited for,
  // and its request is ended, because the next one may need the same computer.
  const until = AbortSignal.any([AbortSignal.timeout(msForMeaning), ...(signal ? [signal] : [])]);
  const ranked = await within(() => services.skills.ranker(space.id, query, best.map(words), until), until).catch((): number[] => []);
  signal?.throwIfAborted();
  const order = [...new Set([...ranked.flatMap((index) => best[index] ?? []), ...best])];

  const firsts = pages.flatMap(({ number }) => order.find((passage) => passage.number === number) ?? byWords.find((passage) => passage.number === number) ?? []);
  const cost = (text: string) => size(text) + between.length;
  const share = firsts.reduce((sum, { text }) => sum + cost(text), 0) > room ? Math.floor(room / firsts.length) - between.length : Infinity;
  const chosen = new Map(firsts.map((passage) => [passage, share === Infinity ? passage.text : cut(passage.text, share)]));
  let left = room - [...chosen.values()].reduce((sum, text) => sum + cost(text), 0);
  for (const passage of order) {
    if (chosen.has(passage) || cost(passage.text) > left) continue;
    chosen.set(passage, passage.text);
    left -= cost(passage.text);
  }
  return all.flatMap((passage) => { const text = chosen.get(passage); return text ? [{ number: passage.number, text }] : []; });
}
