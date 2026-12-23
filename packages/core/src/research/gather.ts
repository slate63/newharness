import { comparable, type ResearchPlan, type WebPage } from "@newharness/protocol";
import { asSource } from "../conversation/source.ts";
import { UserError } from "../errors.ts";
import { firstOf, readable } from "../online/characters.ts";
import { chosen } from "../online/find-web.ts";
import { bestPassages, between } from "../online/rank-passages.ts";
import { factsOf } from "../online/read-web.ts";
import type { FoundPage } from "../online/search/adapter.ts";
import { searchWords, type SearchAnswer, type Web, webOf } from "../online/web.ts";
import type { Services } from "../server/services.ts";
import { today } from "../storage/settings.ts";
import { askIn, askModel, isTooLong } from "./ask-model.ts";
import { type Fact, keepProven, thinParts } from "./evidence.ts";
import { factsAsk, gapsAsk, longestFact, mostFacts, pageRooms, pickAsk, planAsk, wholeQuestion } from "./prompts.ts";
import { type Piece, ResearchPaused, type Run } from "./run.ts";
import { readPiece, readResearch, type ResearchStep } from "./store.ts";

/** `notes`: what the report has to say about how it was made. */
export type Gathered = { facts: Fact[]; notes: string[] };
type Query = { key: string; part: number; words: string };
/** What is kept of a search: nothing that its service says of the pages. `full`: the conversation had no numbers left. */
type Searched = { query: string; pages: number[]; full: boolean };
type Unnumbered = Omit<Fact, "number">;

const msToRead = 20_000, mostListed = 20, longestQuery = 300;
const mostOfPlan = { title: 200, text: 300, questions: 3, parts: 6, queries: 2 };
const limitReached = "The limit for searches was reached, so this report rests on fewer pages.";
const noNumbersLeft = "This conversation has reached 500 web pages, so this report rests on fewer pages.";
const noRoom = "This conversation has reached 500 web pages. Start the research in a new chat.";
const nothingFound = "The searches found no pages. Try the question in other words.";
const nothingReadable = "None of the pages found could be read.";
const nothingSaid = "The pages found say nothing about this question.";
const endedEarly = "The research ended before a page was read, so there is nothing to report.";

/** Words of a model or a file on one line. */
export const line = (text: string, most: number): string => firstOf(readable(text).replace(/\s+/g, " ").trim(), most).trimEnd();
const query = (text: string): string => firstOf(searchWords(text), longestQuery).trimEnd();
/** What a piece gave that is done. */
export const kept = <T>(run: Run, step: ResearchStep, key: string): T | undefined => readPiece(run.space, run.id, step, key)?.value as T | undefined;
/** The first of every list, then the second ones, and so on. */
const inTurns = <T>(lists: readonly (readonly T[])[]): T[] =>
  Array.from({ length: Math.max(0, ...lists.map((each) => each.length)) }, (_, turn) => lists.flatMap((each) => each.slice(turn, turn + 1))).flat();

/** What the question is split into. The model knows only the question and the date. */
export async function planOf(run: Run): Promise<ResearchPlan> {
  const { question } = run, answer = await askModel(run, "plan", "1", planAsk(question, today(run.space)));
  const parts = (answer?.parts ?? []).flatMap(({ text, queries }) => {
    const words = queries.map(query).filter(Boolean).slice(0, mostOfPlan.queries), about = line(text, mostOfPlan.text) || words[0];
    return about ? [{ text: about, queries: words.length ? words : [query(about)] }] : [];
  }).slice(0, mostOfPlan.parts);
  return {
    title: line(answer?.title ?? "", mostOfPlan.title) || line(question, mostOfPlan.title),
    questions: (answer?.questions ?? []).map((text) => line(text, mostOfPlan.text)).filter(Boolean).slice(0, mostOfPlan.questions).map((text) => ({ text, answer: "" })),
    parts: parts.length ? parts : [{ text: line(question, mostOfPlan.text), queries: [query(question)] }],
  };
}

/** The service did not answer a search, or a limit does not allow it. */
class SearchFailed extends Error {
  readonly refused: boolean;
  constructor({ code, message }: UserError) { super(message); this.refused = code === "refused"; }
}

/**
 * Searches for each part of the question, reads the pages that the model picks, and once more where too little was found. Can be called again at any
 * time: what is done is taken from its pieces, and what came of it all is a piece too, so the report always rests on the same facts.
 */
export async function gather(services: Services, run: Run, dropped?: (facts: number) => void): Promise<Gathered> {
  const before = kept<Gathered>(run, "gaps", "facts");
  // It found nothing and the files of the project gave nothing either. One that the person had finished too early can still search.
  return before && (before.facts.length || readPiece(run.space, run.id, "outline", "files")) ? before : new Gathering(services, run, dropped).all();
}

class Gathering {
  readonly #services: Services;
  readonly #run: Run;
  readonly #web: Web;
  readonly #plan: ResearchPlan;
  readonly #question: string;
  readonly #dropped: ((facts: number) => void) | undefined;
  readonly #facts: Unnumbered[] = [];
  /** Numbers of the pages whose turn has come, and how many of them could be read. */
  readonly #tried = new Set<number>();
  #read = 0;
  /** Results that were not picked. The next search for the same part can still bring them up. */
  readonly #passedOver = new Map<number, FoundPage[]>();
  readonly #picked = new Set<string>();
  #anyFound = false;
  #full = false;
  /** The server or the person has no searches left. */
  #refused = false;
  /** A search had to be sent again, and the size of this research did not allow it. */
  #usedUp = false;
  /** Why the last search failed. */
  #problem = "";

  constructor(services: Services, run: Run, dropped?: (facts: number) => void) {
    if (!run.plan) throw new Error("Research has no plan.");
    this.#services = services;
    this.#dropped = dropped;
    this.#run = run;
    this.#web = webOf(services);
    this.#plan = run.plan;
    this.#question = wholeQuestion(run);
  }

  async all(): Promise<Gathered> {
    const { limits } = this.#run, { parts } = this.#plan;
    // The share of the pages that the last searches will need.
    const forGaps = Math.ceil((limits.pages * limits.gaps) / limits.searches);
    const first = this.#queries(inTurns(parts.map(({ queries }, index) => queries.map((words, place) => ({ key: `${index + 1}.${place + 1}`, part: index + 1, words }))))).slice(0, limits.searches - limits.gaps);
    // What could still be read for the first searches does not matter any more once the gaps are known.
    const done = kept<number[]>(this.#run, "gaps", "parts") !== undefined;
    await this.#searchAndRead(first, limits.pages - forGaps, !done);
    const more = await this.#gaps(first);
    if (more.length) await this.#searchAndRead(more, limits.pages, true);
    return this.#end();
  }
  /** Each once, however it is written. */
  #queries(wanted: Query[], before: readonly Query[] = []): Query[] {
    const known = new Set(before.map(({ words }) => query(words).toLowerCase()));
    return wanted.flatMap((each) => {
      const words = query(each.words);
      if (!words || known.has(words.toLowerCase())) return [];
      known.add(words.toLowerCase());
      return [{ ...each, words }];
    });
  }
  /** How many were sent, also before a restart. */
  get #searches(): number { return readResearch(this.#run.space, this.#run.id).counts.searches; }

  async #searchAndRead(queries: readonly Query[], mostPages: number, open: boolean): Promise<void> {
    // One more for each search than are needed, because some cannot be read.
    const each = Math.min(10, Math.ceil((mostPages - this.#read) / Math.max(1, queries.length)) + 1);
    const known = new Map(this.#web.pages.list(this.#run.space, this.#run.conversationId).map((page) => [page.number, page]));
    const lists = queries.map((wanted) => ({ wanted, searched: kept<Searched>(this.#run, "search", wanted.key) }));
    const before = lists.flatMap(({ searched }) => searched?.pages ?? []);
    for (const number of before) this.#remember(known.get(number));
    const missing = mostPages - this.#read - new Set(before.filter((number) => !this.#tried.has(number) && this.#wasOpened(number))).size;
    for (const list of lists) {
      const { wanted, searched } = list, lost = new Set(open && missing > 0 ? searched?.pages.filter((number) => this.#isLost(known.get(number), number)) : []);
      if (searched?.full) this.#full = true;
      if ((searched && !lost.size) || !open || this.#full || this.#refused || !this.#run.mayRead) continue;
      if (this.#searches >= this.#run.limits.searches) { this.#usedUp ||= searched !== undefined; continue; }
      list.searched = await this.#search(wanted, searched ? lost.size : each, searched?.pages.filter((number) => !lost.has(number))) ?? searched;
    }
    // The best of every search first.
    await this.#readAll(inTurns(lists.map(({ searched }) => searched?.pages ?? [])), open ? mostPages : 0);
  }
  #wasOpened(number: number): boolean { return kept<boolean>(this.#run, "read", `page ${number}`) === true; }
  /** The server was started again before it was read, and its service does not let anything about it be stored. */
  #isLost(page: WebPage | undefined, number: number): boolean { return page?.state !== "read" && !page?.address && kept<boolean>(this.#run, "read", `page ${number}`) === undefined; }
  #remember(page: Pick<WebPage, "address"> | undefined): void { if (page?.address) this.#picked.add(comparable(page.address)); }

  /** Sends a search and has the model pick from what it found. With `before` it takes the place of an earlier one, whose other pages stay. */
  async #search({ key, part, words }: Query, count: number, before?: number[]): Promise<Searched | undefined> {
    const { space, conversationId } = this.#run;
    try {
      const searched = await this.#run.piece("search", key, async (piece): Promise<Searched> => {
        let answer: SearchAnswer;
        try { answer = await this.#web.search(space, conversationId, words, piece.signal); } catch (error) { throw error instanceof UserError ? new SearchFailed(error) : error; }
        this.#run.count({ searches: this.#searches + 1 });
        const fresh = chosen(words, [...answer.results, ...(this.#passedOver.get(part) ?? [])]).filter(({ address }) => !this.#picked.has(comparable(address))).slice(0, mostListed);
        const picks = await this.#pick(piece, part, fresh, count);
        this.#passedOver.set(part, fresh.filter((result) => !picks.includes(result)));
        let found: WebPage[] = [];
        if (picks.length) try { found = this.#web.pages.found(space, conversationId, picks, answer.keeps, "research"); } catch (error) { if (!(error instanceof UserError && error.code === "refused")) throw error; }
        found.forEach((page) => this.#remember(page));
        return { query: words, pages: [...(before ?? []), ...found.map(({ number }) => number)], full: found.length < picks.length };
      }, { anew: before !== undefined });
      this.#full ||= searched.full;
      return searched;
    } catch (error) {
      if (!(error instanceof SearchFailed)) throw error;
      // It is no piece, so it is tried again when the research is continued.
      this.#refused ||= error.refused;
      this.#problem = error.message;
      return undefined;
    }
  }
  async #pick(piece: Piece, part: number, results: readonly FoundPage[], count: number): Promise<FoundPage[]> {
    if (results.length <= count) return [...results];
    const answer = await askIn(piece, pickAsk(this.#question, this.#partText(part), results, count)).catch((error: unknown) => { if (isTooLong(error)) return undefined; throw error; });
    const picks = [...new Set(answer?.numbers)].flatMap((number) => results[number - 1] ?? []);
    // Without an answer that can be used the ranking counts.
    return (picks.length ? picks : results).slice(0, count);
  }
  #partText(part: number): string { return this.#plan.parts[part - 1]?.text ?? ""; }

  /** One after the other. What was read before is there again, also when nothing more may be read. */
  async #readAll(numbers: readonly number[], most: number): Promise<void> {
    const { space, conversationId } = this.#run, { pages } = this.#web;
    for (const number of numbers) {
      if (this.#tried.has(number)) continue;
      const key = `facts ${number}`, before = kept<Unnumbered[]>(this.#run, "read", key);
      if (!before && (this.#read >= most || !this.#run.mayRead)) continue;
      this.#tried.add(number);
      this.#anyFound = true;
      const opened = before !== undefined || await this.#run.piece("read", `page ${number}`, async ({ signal }) => {
        try {
          const page = await pages.open(space, conversationId, { number }, { ms: msToRead, signal, typed: false, redirects: "all" });
          return "state" in page && page.state === "read";
        } catch (error) { if (error instanceof UserError) return false; throw error; }
      });
      if (!opened) continue;
      this.#read++;
      if (!before) this.#run.count({ pages: this.#read });
      this.#facts.push(...(before ?? await this.#run.piece("read", key, (piece) => this.#factsOf(piece, number))));
      if (!before) this.#run.count({ facts: this.#facts.length });
    }
  }
  /** What the page says about the question, as far as its own words prove it. */
  async #factsOf(piece: Piece, number: number): Promise<Unnumbered[]> {
    const { space, conversationId } = this.#run, parts = this.#plan.parts.map(({ text }) => text);
    let saved: { page: WebPage; text: string };
    try { saved = this.#web.pages.text(space, conversationId, number); } catch (error) { if (error instanceof UserError) return []; throw error; }
    const { page, text } = saved;
    for (const room of pageRooms) {
      const passages = await bestPassages(this.#services, space, [this.#question, ...parts].join("\n"), [{ number, text }], room, piece.signal);
      try {
        const answer = await askIn(piece, factsAsk(this.#question, parts, asSource(`web page ${number}`, passages.map((passage) => passage.text).join(between), factsOf(page, page.title))));
        const facts = (answer?.facts ?? []).slice(0, mostFacts).map(({ part, fact, copied }): Fact => ({ number: 0, part, fact: line(fact, longestFact), copied: line(copied, 2000), page: number, site: page.site }));
        const proven = keepProven(facts.filter(({ part, fact }) => fact && part >= 1 && part <= parts.length), () => text);
        this.#dropped?.(facts.length - proven.length);
        return proven.map(({ number: _number, ...fact }) => fact);
      } catch (error) { if (!isTooLong(error)) throw error; }
    }
    return [];
  }

  /** New searches for the parts of which too little is known. */
  async #gaps(before: readonly Query[]): Promise<Query[]> {
    const { limits } = this.#run, facts = this.#facts.map((fact, index) => ({ ...fact, number: index + 1 }));
    const left = this.#full || this.#refused ? 0 : limits.searches - this.#searches;
    const about = (part: number) => facts.filter((fact) => fact.part === part);
    const parts = kept<number[]>(this.#run, "gaps", "parts") ?? (left > 0 && this.#read < limits.pages && this.#run.mayRead && (this.#anyFound || !this.#problem)
      // Those of which the least is known go first. More than there are searches for need no words.
      ? await this.#run.piece("gaps", "parts", async () => thinParts(facts, this.#plan.parts.length).sort((a, b) => about(a).length - about(b).length || a - b).slice(0, left)) : []);
    const lists: Query[][] = [];
    for (const part of parts) {
      const key = `queries ${part}`;
      if (!this.#run.mayRead && kept(this.#run, "gaps", key) === undefined) continue;
      const used = before.filter((each) => each.part === part).map(({ words }) => words);
      const answer = await askModel(this.#run, "gaps", key, gapsAsk(this.#question, this.#partText(part), about(part), used));
      lists.push((answer?.queries ?? []).slice(0, 2).map((words, place) => ({ key: `gap ${part}.${place + 1}`, part, words })));
    }
    return this.#queries(inTurns(lists), before);
  }

  async #end(): Promise<Gathered> {
    const { useProject, mayRead } = this.#run, notes: string[] = [];
    // It can go on later, and then everything that is done stays.
    if (!this.#anyFound && this.#problem && mayRead) throw new ResearchPaused(this.#problem);
    if (!this.#facts.length) {
      const problem = this.#read ? nothingSaid : this.#anyFound ? nothingReadable : this.#full ? noRoom : mayRead ? nothingFound : endedEarly;
      // The files of the project may still answer the question.
      if (!useProject) throw new UserError("unavailable", problem);
      notes.push(problem);
    }
    if (this.#refused || this.#usedUp) notes.push(limitReached);
    if (this.#full) notes.push(noNumbersLeft);
    return this.#run.piece("gaps", "facts", async () => ({ facts: this.#facts.map((fact, index) => ({ number: index + 1, ...fact })), notes }), { anew: true });
  }
}
