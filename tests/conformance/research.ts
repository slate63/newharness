import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, request as requestPlain } from "node:http";
import { request as requestSecure } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FoundPage } from "../../packages/core/src/online/search/adapter.ts";
import { webOf } from "../../packages/core/src/online/web.ts";
import { askIn } from "../../packages/core/src/research/ask-model.ts";
import type { Fact } from "../../packages/core/src/research/evidence.ts";
import { type Ask, checkAsk, factsAsk, gapsAsk, outlineAsk, pickAsk, planAsk, rewriteAsk } from "../../packages/core/src/research/prompts.ts";
import { researchOf } from "../../packages/core/src/research/research.ts";
import { stepsFor } from "../../packages/core/src/research/steps.ts";
import { workedMs } from "../../packages/core/src/research/store.ts";
import { lexicalScores, rankByScore } from "../../packages/core/src/search/rank.ts";
import { asSource } from "../../packages/core/src/conversation/source.ts";
import type { ResolvedModel } from "../../packages/core/src/models/connections.ts";
import type { ConformanceRow, ModelEndpoint } from "../../packages/runtime/src/index.ts";
import { FakeWeb } from "../fixtures/fake-web.ts";
import { startTestServer } from "../fixtures/server.ts";
import { htmlOf, savedPages, type SavedPage, savedQuestions } from "./research-pages.ts";

const results = savedPages.map(({ host, title, text }): FoundPage => ({ address: `http://${host}/`, title, snippet: text[0]?.slice(0, 200) ?? "", date: null }));
/** A search service that knows the saved pages and nothing else. */
const search = (query: string): FoundPage[] => rankByScore(lexicalScores(query, savedPages.map(({ title, text }) => [title, ...text].join("\n")))).flatMap((index) => results[index] ?? []).slice(0, 10);

/** The pretended web reaches only programs on this computer, so a model elsewhere is passed on from here. */
async function passOn(address: string): Promise<{ address: string; close: () => void }> {
  const { hostname, port, protocol, pathname } = new URL(address), send = protocol === "https:" ? requestSecure : requestPlain;
  const server = createServer((request, response) => {
    const { host: _host, ...headers } = request.headers;
    const onward = send({ protocol, hostname: hostname.replace(/^\[|\]$/g, ""), port, path: request.url, method: request.method, headers }, (answer) => { response.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(response); });
    onward.on("error", () => response.destroy());
    response.on("close", () => onward.destroy());
    request.pipe(onward);
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}${pathname === "/" ? "" : pathname}`, close: () => { server.closeAllConnections(); server.close(); } };
}

const columns = [["Question", 10], ["Result", 10], ["Facts kept", 12], ["Facts dropped", 15], ["Statements taken out", 22], ["Minutes", 7]] as const;
const tableLine = (cells: readonly string[]): string => `      ${cells.map((cell, index) => cell.padEnd(columns[index]?.[1] ?? 0)).join("").trimEnd()}`;

/** Three whole researches of the size "Standard" on a real server, on saved pages only. Whether the reports are good is for a person to say, so they are kept. */
async function wholeResearch(endpoint: ModelEndpoint, print: (line: string) => void): Promise<ConformanceRow> {
  const web = new FakeWeb(), folder = mkdtempSync(join(tmpdir(), "nh-research-"));
  for (const page of savedPages) web.site(page.host, (path) => (path === "/robots.txt" ? { status: 404 } : { headers: { "content-type": "text/html" }, body: htmlOf(page) }));
  const model = await passOn(endpoint.baseUrl);
  try {
    const server = await startTestServer({ web, env: { NH_MODEL_ADDRESS: model.address, NH_MODEL_KIND: endpoint.kind } });
    try {
      const client = await server.administrator(), { services } = server.core;
      const connection = (await client.call("models.connections", {})).find(({ models }) => models.some(({ id }) => id === endpoint.model));
      if (!connection) throw new Error(`The server does not find ${endpoint.model} at ${endpoint.baseUrl}.`);
      webOf(services).adapters = [{ id: "wikipedia", keeps: true, host: () => "en.wikipedia.org:443", search: async ({ query }) => search(query) }];
      await client.confirmed("web.saveSettings", { provider: "wikipedia" });
      let dropped = 0;
      researchOf(services).steps = stepsFor(services, (facts) => { dropped += facts; });
      const space = services.spaces.get((await client.call("server.info", {})).user.id);
      print(tableLine(columns.map(([name]) => name)));
      let finished = 0;
      const problems: string[] = [];
      for (const [index, { question }] of savedQuestions.entries()) {
        dropped = 0;
        let now = await client.call("research.start", { conversationId: null, question, size: "standard", askFirst: false, model: { connectionId: connection.id, model: endpoint.model } });
        while (["planning", "queued", "running"].includes(now.state)) { await new Promise((resolve) => { setTimeout(resolve, 200); }); now = await client.call("research.get", { id: now.id }); }
        print(tableLine([String(index + 1), now.state, String(now.counts.facts), String(dropped), String(now.counts.removed), (workedMs(space, now.id) / 60_000).toFixed(1)]));
        if (now.state === "finished" && now.reportItemId) {
          finished++;
          writeFileSync(join(folder, `${index + 1}.md`), (await client.call("panel.content", { conversationId: now.conversationId, id: now.reportItemId })).content);
        } else problems.push(`${index + 1}: ${now.problem}`);
        // One that is paused would keep the next one waiting for its model.
        if (now.state === "paused") await client.call("research.cancel", { id: now.id });
      }
      client.close();
      print(`      The reports, for a person to read: ${folder}`);
      return { test: "Research that ends with a report", passed: finished, of: savedQuestions.length, floor: savedQuestions.length, ok: finished === savedQuestions.length, note: problems.join(", ") };
    } finally { await server.stop(); }
  } finally { model.close(); }
}

/** Every question of research that wants JSON, twenty in all, made from the saved pages. */
function questionsWithForm(): Ask<unknown>[] {
  const day = { weekday: "Wednesday", date: "2026-12-23" };
  const each = savedQuestions.map(({ question, pages }) => {
    const parts = pages.slice(0, 3).map(({ title }) => title);
    const facts = pages.slice(0, 3).flatMap(({ host, text }, page) => text.map((fact, place): Fact => ({ number: page * 10 + place + 1, part: page + 1, fact, copied: fact, page: page + 1, site: host })));
    const source = (page: SavedPage, number: number) => asSource(`web page ${number}`, page.text.join("\n\n"));
    return { question, pages, parts, facts, source };
  });
  return [
    ...each.map(({ question }) => planAsk(question, day)),
    ...each.map(({ question, parts }) => pickAsk(question, parts[0] ?? "", search(question), 3)),
    ...each.flatMap(({ question, pages, parts, source }) => pages.slice(0, 2).map((page, index) => factsAsk(question, parts, source(page, index + 1)))),
    ...each.slice(0, 2).map(({ question, parts, facts }) => gapsAsk(question, parts[0] ?? "", facts.slice(0, 1), [question])),
    ...each.slice(0, 2).map(({ question, facts }) => outlineAsk(question, facts, new Map())),
    ...each.slice(0, 2).map(({ facts }) => checkAsk(facts.slice(0, 6).map(({ fact, copied }) => ({ statement: fact, passages: copied })))),
    ...each.slice(0, 2).map(({ facts }) => rewriteAsk(`${facts[0]?.fact ?? ""} [1]`, facts[1]?.copied ?? "")),
  ] as Ask<unknown>[];
}
/** Whether the program holds the model to the form that is asked for. There is no second try here, which research itself has. */
async function forms(endpoint: ModelEndpoint): Promise<ConformanceRow> {
  const asks = questionsWithForm(), model = { endpoint } as ResolvedModel;
  let passed = 0, problem = "";
  for (const { message, schema, maxTokens } of asks) {
    try {
      if (await askIn({ atModel: (ask) => ask(model, new AbortController().signal) }, { message, schema, maxTokens }) !== undefined) passed++;
    } catch (error) { problem ||= error instanceof Error ? error.message : String(error); }
  }
  return { test: "Answers in the form asked for", passed, of: asks.length, floor: asks.length, ok: passed === asks.length, note: problem };
}

/** How well a model does research, without the internet. */
export async function researchTier(endpoint: ModelEndpoint, { report, print }: { report: (row: ConformanceRow) => void; print: (line: string) => void }): Promise<ConformanceRow[]> {
  const rows: ConformanceRow[] = [];
  for (const measure of [() => forms(endpoint), () => wholeResearch(endpoint, print)]) { const row = await measure(); report(row); rows.push(row); }
  return rows;
}
