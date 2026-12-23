import type { SearchAdapter } from "../../packages/core/src/online/search/adapter.ts";
import type { ResearchPlan } from "../../packages/protocol/src/index.ts";
import type { FakeReply, FakeRequest } from "./fake-model.ts";
import type { FakeAnswer, FakeWeb } from "./fake-web.ts";

/** What research asks a model, told apart by how each message begins. */
export type ResearchAsk = "plan" | "search" | "read" | "gaps" | "outline" | "write" | "check" | "rewrite" | "summary";
const contentOf = (request: FakeRequest, role: string) => String(request.messages.find((message) => message.role === role)?.content ?? "");
export const asked = (request: FakeRequest): string => contentOf(request, "user");
export function askOf(request: FakeRequest): ResearchAsk | undefined {
  if (!contentOf(request, "system").startsWith("[research]")) return undefined;
  const text = asked(request), begins = ([["plan", "Today is "], ["check", "Do the passages support"], ["rewrite", "Page passages:"]] as const).find(([, words]) => text.startsWith(words));
  if (begins) return begins[0];
  return ([["search", "\nSearch results:"], ["read", "\nWrite down up to 6 facts"], ["gaps", "\nKnown so far:"], ["outline", "\nFacts, each with its number"], ["write", "\nSections of the report:"], ["summary", "\nReport:"]] as const).find(([, words]) => text.includes(words))?.[0];
}
/** The statements that a request wants checked, in their order. */
export const statementsIn = (request: FakeRequest): string[] => [...asked(request).matchAll(/^\d+\. Statement: (.*)$/gm)].map((match) => match[1] ?? "");
export const json = (value: unknown): FakeReply => ({ text: JSON.stringify(value) });

export const question = "How do herons live?";
export const plan: ResearchPlan = { title: "The life of herons", questions: [], parts: [{ text: "Where they nest", queries: ["heron nests"] }, { text: "What they eat", queries: ["heron food"] }, { text: "How large they are", queries: ["heron size"] }] };
/** Six pretended sites, two for each query. `proof` stands on the page, and the model makes `fact` of it. */
export const sites: Record<string, { query: string; part: number; proof: string; fact: string }> = {
  "nests.example": { query: "heron nests", part: 1, proof: "Herons build their nests in tall trees near the water.", fact: "Herons nest in tall trees." },
  "trees.example": { query: "heron nests", part: 1, proof: "One colony in tall trees can hold 240 nests of herons.", fact: "A colony can hold 240 nests." },
  "food.example": { query: "heron food", part: 2, proof: "Grey herons eat fish, frogs and sometimes young birds.", fact: "Herons eat fish, frogs and young birds." },
  "frogs.example": { query: "heron food", part: 2, proof: "In spring 35 percent of what they eat is frogs.", fact: "In spring 35 percent of their food is frogs." },
  "size.example": { query: "heron size", part: 3, proof: "An adult grey heron weighs about 1,500 grams.", fact: "An adult weighs 1,500 grams." },
  "wings.example": { query: "heron size", part: 3, proof: "The open wings of a grey heron span 185 centimetres.", fact: "The wings span 185 centimetres." },
};
const filler = "The bird stands in shallow water and waits there for a long time. ".repeat(6);
const pageOf = (host: string, proof: string): FakeAnswer => ({ headers: { "content-type": "text/html" }, body: `<html><head><title>Page of ${host}</title></head><body><article><h1>${host}</h1><p>${filler}</p><p>${proof}</p></article></body></html>` });
export function addSites(web: FakeWeb): void { for (const [host, { proof }] of Object.entries(sites)) web.site(host, (path) => (path === "/robots.txt" ? { status: 404 } : pageOf(host, proof))); }
/** The hosts whose pages were asked for, in order. */
export const opened = (web: FakeWeb): string[] => web.requests.filter(({ host, path }) => host in sites && path !== "/robots.txt").map(({ host }) => host);

/** A search service that finds those sites. It stands in the place of Wikipedia. */
export const searchFor = (sent: string[] = []): SearchAdapter => ({
  id: "wikipedia", keeps: true, host: () => "en.wikipedia.org:443",
  search: async ({ query }) => { sent.push(query); return Object.entries(sites).filter(([, site]) => site.query === query).map(([host]) => ({ address: `http://${host}/`, title: `Page of ${host}`, snippet: query, date: null })); },
});

/** The number of each site's page, as the searches of the plan give them out. */
export const numbers = { nests: 1, trees: 2, food: 3, frogs: 4, size: 5, wings: 6 };
export const sections = [
  { heading: "Nests", facts: [1, 4], text: "Herons nest in tall trees near the water [1]. A colony can hold 240 nests [2]." },
  { heading: "Food", facts: [2, 5], text: "They eat fish, frogs and young birds [3]. In spring 35 percent of it is frogs [4]." },
  { heading: "Size", facts: [3, 6], text: "An adult weighs 1,500 grams [5]. The wings span 185 centimetres [6]." },
];
export const headingOf = (request: FakeRequest): string => /\nWrite the section "([^"]*)"/.exec(asked(request))?.[1] ?? "";
/** What a good model says. A test puts its own words in place of some. */
export const goodModel = (): Record<ResearchAsk, (request: FakeRequest) => FakeReply> => ({
  plan: () => json({ title: plan.title, questions: [], parts: plan.parts }),
  search: () => json({ numbers: [1, 2] }),
  read: (request) => { const site = sites[/<source name="web page \d+" site="([^"]+)"/.exec(asked(request))?.[1] ?? ""]; return json({ facts: site ? [{ part: site.part, fact: site.fact, copied: site.proof }] : [] }); },
  gaps: () => json({ queries: [] }),
  outline: () => json({ sections: sections.map(({ heading, facts }) => ({ heading, facts })) }),
  write: (request) => ({ text: sections.find(({ heading }) => heading === headingOf(request))?.text ?? "" }),
  check: (request) => json({ verdicts: statementsIn(request).map((_, index) => ({ number: index + 1, supported: "yes" })) }),
  rewrite: () => json({ sentence: "" }),
  summary: () => ({ text: "Herons nest in tall trees [1] and eat fish [3]. An adult weighs 1,500 grams [5]." }),
});
