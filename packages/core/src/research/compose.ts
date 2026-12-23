import { UserError } from "../errors.ts";
import { firstOf, readable } from "../online/characters.ts";
import { closest, type Comparable, missingFrom, prepared } from "../online/compare-text.ts";
import { between } from "../online/rank-passages.ts";
import { type Web, webOf } from "../online/web.ts";
import { lexicalScores } from "../search/rank.ts";
import type { Services } from "../server/services.ts";
import { today } from "../storage/settings.ts";
import { askModel } from "./ask-model.ts";
import { type Fact, fileLetters } from "./evidence.ts";
import { type Gathered, kept, line } from "./gather.ts";
import { type Ask, checkAsk, longestFact, markOf, mostChecked, outlineAsk, rewriteAsk, sectionAsk, summaryAsk, wholeQuestion } from "./prompts.ts";
import { writeReport } from "./report.ts";
import type { Run, Steps } from "./run.ts";
import { readPiece, type ResearchStep } from "./store.ts";
import { inPlaceOf, joined, type Statement, statementsOf, withoutCutEnd } from "./statements.ts";

type Section = { heading: string; facts: Fact[] };
type Written = { heading: string; text: string };
/** The sections as the report has them. `unchecked`: there was no time to ask the model about all of their statements. */
type Checked = { sections: Written[]; removed: number; unchecked: boolean };

const mostSections = 7, longestHeading = 200, passagesOfFile = 2, longestPassages = 2000;
const nothingHolds = "Nothing that was written could be proven by the pages found, so there is no report.";
const onlyFacts = "The time was up before the report was written, so it lists the facts that were found.";
const cutShort = (sections: boolean, checks: boolean): string =>
  `The time was up before ${[...(sections ? ["every section was written"] : []), ...(checks ? ["every statement was checked"] : [])].join(" and ")}.`;

/** Writes the report from the facts. Can be called again at any time: what is done is taken from its pieces. */
export const compose = (services: Services, run: Run, gathered: Gathered): ReturnType<Steps["work"]> => new Composing(services, run).all(gathered);

/** What the pages and files say, by the number or letter that stands for each. Only those that gave a fact can prove something. */
class Proof {
  readonly names: ReadonlySet<string>;
  readonly #copied = new Map<string, string[]>();
  readonly #pageText: (number: number) => string | undefined;
  readonly #whole = new Map<string, { text: string; words: Comparable }>();
  constructor(facts: readonly Fact[], nameOf: (fact: Fact) => string, pageText: (number: number) => string | undefined) {
    for (const fact of facts) { const name = nameOf(fact); this.#copied.set(name, [...(this.#copied.get(name) ?? []), fact.copied]); }
    this.names = new Set(this.#copied.keys());
    this.#pageText = pageText;
  }
  /** All of a page, but of a file only what was taken from it. */
  #of(name: string): { text: string; words: Comparable } {
    let whole = this.#whole.get(name);
    if (!whole) {
      const copied = (this.#copied.get(name) ?? []).join("\n\n"), text = /^\d/.test(name) ? (this.#pageText(Number(name)) ?? copied) : copied;
      this.#whole.set(name, whole = { text, words: prepared(text) });
    }
    return whole;
  }
  /** Whether a figure or a quotation stands in none of them. */
  lacks(statement: string, names: readonly string[]): boolean {
    let missing: string[] | undefined;
    for (const name of names) {
      const here = missingFrom(statement, this.#of(name).words);
      missing = missing?.filter((each) => here.includes(each)) ?? here;
      if (!missing.length) return false;
    }
    return true;
  }
  /** Their passages that are closest to a statement: the words that prove their facts, and for the pages it names also the closest line. */
  passages(statement: string, names: readonly string[], cited: boolean): string {
    const all = [...new Set(names.flatMap((name) => [...(this.#copied.get(name) ?? []), ...(cited ? [closest(statement, this.#of(name).text)] : [])]))].filter(Boolean);
    const scores = lexicalScores(statement, all);
    return firstOf(all.map((text, index) => ({ text, score: scores[index] ?? 0 })).sort((a, b) => b.score - a.score).map(({ text }) => text).join(between), longestPassages);
  }
}

class Composing {
  readonly #services: Services;
  readonly #run: Run;
  readonly #web: Web;
  readonly #question: string;
  readonly #parts: string[];
  constructor(services: Services, run: Run) {
    if (!run.plan) throw new Error("Research has no plan.");
    this.#services = services;
    this.#run = run;
    this.#web = webOf(services);
    this.#question = wholeQuestion(run);
    this.#parts = run.plan.parts.map(({ text }) => text);
  }

  async all({ facts: found, notes }: Gathered): ReturnType<Steps["work"]> {
    const run = this.#run, facts = [...found, ...await this.#fromFiles(found, notes)];
    const letters = fileLetters(facts), nameOf = (fact: Fact) => markOf(fact, letters).slice(1, -1), proof = new Proof(facts, nameOf, (number) => this.#pageText(number));
    const lists = (sections: readonly Section[]) => sections.map(({ heading, facts: own }) => ({ heading, text: [...new Set(own.map((fact) => `- ${fact.fact} ${markOf(fact, letters)}`))].join("\n") }));

    const planned = await this.#outline(facts, letters);
    run.count({ sections: planned.length });
    const written = await this.#write(planned, letters, lists);
    const inTime = written.length > 0, shown = inTime ? planned.slice(0, written.length) : planned;
    const sources = shown.map((section) => [...new Set(section.facts.map(nameOf))]);
    const checked = await this.#checked(inTime ? written : lists(planned), sources, proof);
    let { sections } = checked;
    if (!sections.some(({ text }) => text)) {
      // The facts themselves are proven by the words that were copied for them.
      sections = lists(shown).map(({ heading, text }, index) => ({ heading, text: this.#byCode(statementsOf(text, proof.names), sources[index] ?? [], proof).text }));
      if (!sections.some(({ text }) => text)) throw new UserError("unavailable", nothingHolds);
    }
    sections = sections.filter(({ text }) => text);
    const { text: summary, removed } = await this.#summary(sections, proof);
    run.count({ removed: checked.removed + removed });

    const left = planned.length - shown.length, used = new Set(shown.flatMap((section) => section.facts.map(({ part }) => part)));
    const notFound = this.#parts.filter((_, index) => facts.filter(({ part }) => part === index + 1).length < 2 || (left > 0 && !used.has(index + 1)));
    const late = !inTime ? [onlyFacts] : left || checked.unchecked ? [cutShort(left > 0, checked.unchecked)] : [];
    const pages = this.#web.pages.list(run.space, run.conversationId).filter(({ number, state }) => state === "read" && kept<boolean>(run, "read", `page ${number}`) === true);
    const title = run.plan?.title.trim() || line(run.question, longestHeading);
    return { title, summary, report: writeReport({ title, summary, sections, notFound, notes: [...notes, ...late], facts, pages, model: run.model.model, date: today(run.space).date, removed: checked.removed + removed }) };
  }

  /** Asks the model while there is time. What was asked before is known without any. */
  #ask<T>(step: ResearchStep, key: string, ask: () => Ask<T>): Promise<T | undefined> | "late" {
    return this.#run.mayWrite || readPiece(this.#run.space, this.#run.id, step, key) ? askModel(this.#run, step, key, ask()) : "late";
  }
  #pageText(number: number): string | undefined {
    try { return this.#web.pages.text(this.#run.space, this.#run.conversationId, number).text; } catch (error) { if (error instanceof UserError) return undefined; throw error; }
  }

  /** What the files of the project say about each part. They are looked at only here, because nothing is searched for on the web any more. */
  async #fromFiles(found: readonly Fact[], notes: readonly string[]): Promise<Fact[]> {
    const { space, conversationId, useProject } = this.#run;
    if (!useProject) return [];
    return this.#run.piece("outline", "files", async () => {
      const { projectId } = space.conversation(conversationId), facts: Fact[] = [];
      if (projectId) for (const [index, part] of this.#parts.entries()) {
        for (const { file, text } of await this.#services.projects.search(space, projectId, `${this.#question}\n${part}`, passagesOfFile)) {
          const copied = readable(text), fact = line(copied, longestFact);
          if (fact) facts.push({ number: found.length + facts.length + 1, part: index + 1, fact, copied, page: 0, site: "", file });
        }
      }
      // Not kept, so that it is looked for again when the person tries again.
      if (!found.length && !facts.length) throw new UserError("unavailable", notes[0] ?? nothingHolds);
      return facts;
    });
  }

  async #outline(facts: readonly Fact[], letters: ReadonlyMap<string, string>): Promise<Section[]> {
    const asked = await this.#ask("outline", "1", () => outlineAsk(this.#question, facts, letters));
    const free = new Map(facts.map((fact) => [fact.number, fact]));
    const take = (number: number) => { const fact = free.get(number); free.delete(number); return fact ?? []; };
    const sections = (asked === "late" ? [] : (asked?.sections ?? [])).flatMap(({ heading, facts: wanted }) => { const name = line(heading, longestHeading); return name ? [{ heading: name, facts: wanted.flatMap(take) }] : []; });
    const usable = sections.filter((section) => section.facts.length).slice(0, mostSections);
    return usable.length ? usable : this.#parts.map((part, index) => ({ heading: part, facts: facts.filter((fact) => fact.part === index + 1) })).filter((section) => section.facts.length);
  }

  /** One section after the other, until the time is up. */
  async #write(planned: readonly Section[], letters: ReadonlyMap<string, string>, lists: (sections: readonly Section[]) => Written[]): Promise<Written[]> {
    const headings = planned.map(({ heading }) => heading), written: Written[] = [];
    for (const [index, section] of planned.entries()) {
      const before = written.at(-1)?.text.split(/\n\s*\n/).at(-1) ?? "";
      const text = await this.#ask("write", String(index + 1), () => sectionAsk(this.#question, headings, section.heading, before, section.facts, letters));
      if (text === "late") break;
      written.push(text === undefined ? lists([section])[0] as Written : { heading: section.heading, text });
      this.#run.count({ sectionsDone: written.length });
    }
    return written;
  }

  /** Kept as a whole, so that a statement stands or falls the same way after a restart. */
  async #checked(written: readonly Written[], sources: readonly string[][], proof: Proof): Promise<Checked> {
    return kept<Checked>(this.#run, "check", "all") ?? this.#check(written, sources, proof).then((checked) => this.#run.piece("check", "all", async () => checked));
  }
  /** Code looks at figures and quotations, and the model at what the rest says. What is right only in part is written once more. */
  async #check(written: readonly Written[], sources: readonly string[][], proof: Proof): Promise<Checked> {
    const { maxTokens } = sectionAsk("", [], "", "", [], new Map());
    const all = written.flatMap(({ text }, section) => withoutCutEnd(statementsOf(text, proof.names), maxTokens).map((statement) => {
      const names = statement.names.length ? statement.names : (sources[section] ?? []);
      return { section, statement: statement as Statement | null, original: statement, names, passages: "", state: proof.lacks(statement.text, names) ? "partly" : "yes" as "yes" | "partly" | "no" };
    }));
    const withPassages = (each: (typeof all)[number]) => { each.passages ||= proof.passages(each.original.text, each.names, each.original.names.length > 0); return each; };
    let unchecked = false;
    for (const [index, batch] of batchesOf(all.filter(({ state, original }) => state === "yes" && !original.framing).map(withPassages)).entries()) {
      const answer = await this.#ask("check", `statements ${index + 1}`, () => checkAsk(batch.map(({ original, passages }) => ({ statement: onOneLine(original.text), passages }))));
      if (answer === "late") { unchecked = true; break; }
      for (const { number, supported } of answer?.verdicts ?? []) { const each = batch[number - 1]; if (each) each.state = supported; }
    }
    let removed = 0;
    for (const [index, each] of all.entries()) {
      if (each.state === "yes") continue;
      const answer = each.state === "partly" ? await this.#ask("check", `again ${index + 1}`, () => rewriteAsk(onOneLine(each.original.text), withPassages(each).passages)) : undefined;
      const anew = answer && answer !== "late" ? inPlaceOf(each.original, answer.sentence) : undefined;
      each.statement = anew && !proof.lacks(anew.text, anew.names.length ? anew.names : each.names) ? { ...anew, before: each.original.before } : null;
      if (!each.statement) removed++;
    }
    const textOf = (section: number) => {
      const own = all.filter((each) => each.section === section);
      // Of headings and heads of tables alone nothing is left to say.
      return own.some(({ statement }) => statement && !statement.framing) ? joined(own.filter(({ statement, original }) => statement || !original.row).map(({ statement, original }) => statement ?? { ...original, text: "" })) : "";
    };
    return { sections: written.map(({ heading }, section) => ({ heading, text: textOf(section) })), removed, unchecked };
  }
  /** Without the statements whose figures or quotations stand nowhere. */
  #byCode(statements: readonly Statement[], sources: readonly string[], proof: Proof): { text: string; removed: number } {
    const left = statements.map((statement) => (proof.lacks(statement.text, statement.names.length ? statement.names : sources) ? { ...statement, text: "" } : statement));
    return { text: joined(left.filter(({ row, text }) => text || !row)), removed: left.filter(({ text }) => !text).length };
  }

  async #summary(sections: readonly Written[], proof: Proof): Promise<{ text: string; removed: number }> {
    const ask = summaryAsk(this.#question, sections), answer = await this.#ask("summary", "1", () => ask);
    const all = answer && answer !== "late" ? this.#byCode(withoutCutEnd(statementsOf(answer, proof.names), ask.maxTokens), [...proof.names], proof) : { text: "", removed: 0 };
    // The first sentence of each section says something, too.
    return all.text ? all : { ...all, text: sections.flatMap(({ text }) => statementsOf(text, proof.names).find(({ framing, row }) => !framing && !row)?.text ?? []).join(" ") };
  }
}

const onOneLine = (text: string): string => firstOf(text.replace(/\s+/g, " "), 1000);

/** At most eight together, and fewer when their passages are long, because all share the room of one question. */
function batchesOf<T extends { passages: string }>(statements: readonly T[]): T[][] {
  const batches: T[][] = [];
  let longest = 0;
  for (const each of statements) {
    const last = batches.at(-1), length = Math.max(longest, each.passages.length);
    if (last && last.length < mostChecked.statements && (last.length + 1) * length <= mostChecked.characters) { last.push(each); longest = length; } else { batches.push([each]); longest = each.passages.length; }
  }
  return batches;
}
