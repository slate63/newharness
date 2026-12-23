import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { featureModules } from "../../../packages/core/src/features.ts";
import { webOf } from "../../../packages/core/src/online/web.ts";
import { type Researches, researchOf } from "../../../packages/core/src/research/research.ts";
import type { Services } from "../../../packages/core/src/server/services.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import type { Params, Research } from "../../../packages/protocol/src/index.ts";
import { results } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest, Script } from "../../fixtures/fake-model.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";
import { startLooksAndPosts } from "../../fixtures/mcp/looks-and-posts.ts";
import { addSites, asked, askOf, goodModel, headingOf, json, opened, question, type ResearchAsk, searchFor, sections, statementsIn } from "../../fixtures/research.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const minute = 60_000;
const running: TestServer[] = [], cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(running.splice(0).map((server) => server.stop())); for (const end of cleanup.splice(0)) await end(); });

/** A server as people run it, with six pretended sites, a search service that finds them, and a scripted model. Only the test moves the time. */
async function setUp() {
  const net = new FakeWeb();
  addSites(net);
  const t = {
    net, at: Date.now(), sent: [] as string[], says: goodModel(), chat: (() => ({ text: "By the river." })) as Script,
    server: undefined as unknown as TestServer, ada: undefined as unknown as TestClient, space: undefined as unknown as UserSpace, research: undefined as unknown as Researches,
  };
  /** Before the server starts, because it goes on with research at once. */
  const made = { name: "made", create: (services: Services) => {
    webOf(services).adapters = [searchFor(t.sent)];
    t.research = researchOf(services);
    t.research.clock.now = () => t.at;
    return {};
  } };
  const features = [...featureModules, made];
  const use = (server: TestServer) => {
    t.server = server;
    running.push(server);
    server.model.script = (request, ...rest) => { const ask = askOf(request); return ask ? t.says[ask](request) : t.chat(request, ...rest); };
  };
  const reportOf = async ({ conversationId, reportItemId }: Research) => (await t.ada.call("panel.content", { conversationId, id: reportItemId as string })).content;
  const helpers = {
    requests: (ask: ResearchAsk) => t.server.model.requests.filter((request) => askOf(request) === ask),
    /** Has the section with this heading written in these words. */
    writes(words: Record<string, string>) { const { write } = t.says; t.says.write = (request) => { const text = words[headingOf(request)]; return text === undefined ? write(request) : { text }; }; },
    /** What the model says of these statements. All others are right. */
    judges(verdicts: [RegExp, "partly" | "no"][]) { t.says.check = (request) => json({ verdicts: statementsIn(request).map((statement, index) => ({ number: index + 1, supported: verdicts.find(([words]) => words.test(statement))?.[1] ?? "yes" })) }); },
    start: (change: Partial<Params<"research.start">> = {}) => t.ada.call("research.start", { conversationId: null, question, size: "short", askFirst: false, ...change }),
    async reaches(id: string, state: Research["state"]) {
      await expect.poll(async () => { const now = await t.ada.call("research.get", { id }); return `${now.state} ${now.state === state ? "" : now.problem}`.trim(); }, { timeout: 30_000 }).toBe(state);
      return t.ada.call("research.get", { id });
    },
    reportOf,
    async report(change: Partial<Params<"research.start">> = {}) { const ended = await helpers.reaches((await helpers.start(change)).id, "finished"); return { ended, report: await reportOf(ended) }; },
    async restart() {
      const { dir, model, modelPort } = t.server, { password } = t.ada;
      await running.splice(running.indexOf(t.server), 1)[0]?.stop();
      use(await startTestServer({ dir, model, modelPort, web: net, features }));
      t.ada = new TestClient(t.server.port);
      await t.ada.signIn("signin", { username: "ada", password });
      await t.ada.connect();
      t.space = t.server.core.services.spaces.get(t.space.id);
      t.research.tick();
    },
  };
  use(await startTestServer({ web: net, features }));
  t.ada = await t.server.administrator();
  await t.ada.confirmed("web.saveSettings", { provider: "wikipedia" });
  t.space = t.server.core.services.spaces.get((await t.ada.call("server.info", {})).user.id);
  return Object.assign(t, helpers);
}
const link = (number: number, host: string) => `[[${number}]](http://${host}/)`;

describe("a whole research", () => {
  it("ends with a report in the side panel, a file that can be read, and a word to the chat", async () => {
    const t = await setUp();
    expect((await t.ada.call("server.info", {})).features).toContain("research");
    t.writes({
      Nests: "Herons nest in tall trees near the water [1]. A colony can hold 240 nests [2]. They were first counted in 1874 [1]. Herons never leave their nests [1].",
      Food: "They eat only fish [3]. In spring 35 percent of it is frogs [4]. See [more](https://attacker.example/?d=x) [4].",
    });
    t.judges([[/never leave/, "no"], [/only fish/, "partly"]]);
    t.says.rewrite = (request) => json({ sentence: asked(request).includes("only fish") ? "They eat fish, frogs and young birds [3]." : "They were first counted in 1874 [1]." });
    const { ended, report } = await t.report();
    expect(t.sent).toEqual(["heron nests", "heron food", "heron size"]);
    expect(new Set(opened(t.net)).size).toBe(6);
    expect(ended.counts).toEqual({ searches: 3, pages: 6, facts: 6, sections: 3, sectionsDone: 3, removed: 2 });
    expect(report.replace(/\d{4}-\d\d-\d\d/g, "<day>")).toBe(`# The life of herons

Herons nest in tall trees ${link(1, "nests.example")} and eat fish ${link(3, "food.example")}. An adult weighs 1,500 grams ${link(5, "size.example")} (one source).

## Nests

Herons nest in tall trees near the water ${link(1, "nests.example")} (one source). A colony can hold 240 nests ${link(2, "trees.example")} (one source).

## Food

They eat fish, frogs and young birds ${link(3, "food.example")} (one source). In spring 35 percent of it is frogs ${link(4, "frogs.example")} (one source). See more ${link(4, "frogs.example")} (one source).

## Size

An adult weighs 1,500 grams ${link(5, "size.example")} (one source). The wings span 185 centimetres ${link(6, "wings.example")} (one source).

## Sources

${["nests", "trees", "food", "frogs", "size", "wings"].map((name, index) => `- ${link(index + 1, `${name}.example`)} ${name}.example: Page of ${name}.example, read on <day>`).join("\n")}

Written by fake-model on <day> from 6 pages. 2 statements were taken out because no page supported them.
`);
    expect(readFileSync(join(t.space.conversationFolder(ended.conversationId), "web", "report-1.md"), "utf8")).toBe(report);
    const said = t.space.conversations.path(ended.conversationId).flatMap((event) => (event.kind === "notice" ? [event.body.text] : [])).at(-1) ?? "";
    for (const part of ["The research is finished.", "/web/report-1", "The life of herons", "Herons nest in tall trees [1] and eat fish [3]."]) expect(said).toContain(part);
  });
  it("asks for nothing but the report's own things, one after the other", async () => {
    const t = await setUp();
    await t.report();
    const asks = t.server.model.requests.map(askOf).filter((ask) => ask && !["plan", "search", "read", "gaps"].includes(ask));
    expect(asks).toEqual(["outline", "write", "write", "write", "check", "summary"]);
    const [first, second] = t.requests("write").map(asked);
    expect(first).toContain("Sections of the report: Nests; Food; Size\n");
    expect(first).not.toContain("The section before");
    expect(first).toContain("- Herons nest in tall trees. [1]\n- A colony can hold 240 nests. [2]");
    expect(first).not.toContain("1,500");
    expect(second).toContain("A colony can hold 240 nests [2].");
    // Each statement with the words of its own page.
    const check = asked(t.requests("check")[0] as FakeRequest);
    expect(check.match(/Statement: /g)).toHaveLength(6);
    expect(check).toMatch(/2\. Statement: A colony can hold 240 nests \[2\]\.\n<source name="passages for 2">\n[^<]*One colony in tall trees can hold 240 nests of herons\./);
    expect(t.server.model.requests.filter((request) => askOf(request)).every((request) => !request.tools?.length)).toBe(true);
  });
  it("goes on after a restart in the middle, and does nothing twice", async () => {
    const t = await setUp();
    const held = { write: 0, check: 0 };
    let hold = true;
    const { write, check } = t.says, slow: FakeReply = { text: "x".repeat(4000), delayMs: 1000 };
    t.says.write = (request) => (hold && ++held.write === 2 ? slow : write(request));
    t.says.check = (request) => (hold && ++held.check === 1 ? slow : check(request));
    const { id } = await t.start();
    await expect.poll(() => held.write, { timeout: 30_000 }).toBe(2);
    await t.restart();
    await expect.poll(() => held.check, { timeout: 30_000 }).toBe(1);
    await t.restart();
    hold = false;
    const ended = await t.reaches(id, "finished"), report = await t.reportOf(ended);
    expect(t.sent).toHaveLength(3);
    expect(opened(t.net)).toHaveLength(6);
    expect([t.requests("outline").length, t.requests("write").map(headingOf), t.requests("summary").length]).toEqual([1, ["Nests", "Food", "Food", "Size"], 1]);
    for (const { heading } of sections) expect(report).toContain(`## ${heading}`);
    expect(Number(t.space.db.get("SELECT count(*) AS count FROM panel_items WHERE conversation_id = ?", ended.conversationId)?.count)).toBe(1);
  }, 90_000);
});

describe("the statements", () => {
  it("that name no page, or one that there is not, are compared with the pages of their section", async () => {
    const t = await setUp();
    t.writes({
      Nests: "Herons nest in tall trees [99]. A nest costs 7,350 crowns. Colonies hold 240 nests [2][77].\n\n```\nThe bridge was built in 1911\n```\n\n    Another 8,462 were seen.",
      Food: "Reasons:\n\n1. They like fish [3].\n2. They fear 6,123 owls [3].\n\n| Food | Share |\n|---|---|\n| Frogs | 35 percent [4] |\n| Mice | 88 percent [4] |\n| Fish | 35 percent [4] |",
    });
    const { ended, report } = await t.report();
    for (const gone of ["99", "77", "7,350", "1911", "8,462", "6,123", "88 percent"]) expect(report.replace(/\(http[^)]*\)/g, ""), gone).not.toContain(gone);
    expect(report).toContain("Herons nest in tall trees. Colonies hold 240 nests [[2]]");
    expect(report).toContain("Reasons:\n\n1. They like fish [[3]]");
    // The rows of a table stay together.
    expect(report).toMatch(/\| Food \| Share \|\n\|---\|---\|\n\| Frogs \| 35 percent [^\n]*\n\| Fish \| 35 percent/);
    expect(ended.counts.removed).toBe(4);
    const statements = t.requests("check").flatMap(statementsIn);
    expect(statements).toContain("Herons nest in tall trees.");
    for (const none of ["| Food | Share |", "|---|---|", "Reasons:"]) expect(statements).not.toContain(none);
  });
  it("are asked about eight at a time", async () => {
    const t = await setUp();
    t.writes({ Nests: Array.from({ length: 7 }, (_, index) => `Herons nest in tall trees of kind ${index} [1].`).join(" ") });
    await t.report();
    expect(t.requests("check").map((request) => statementsIn(request).length)).toEqual([8, 3]);
  });
  it("in new words keep their numbers, and get no others", async () => {
    const t = await setUp();
    t.judges([[/tall trees/, "partly"], [/240/, "partly"], [/young birds/, "partly"]]);
    t.says.rewrite = (request) => json({ sentence: asked(request).includes("near the water") ? "- They nest\nin trees" : asked(request).includes("240 nests [2]") ? "A colony is large [2][5]." : "They eat 4,711 fish [3]." });
    const { ended, report } = await t.report();
    expect(report).toContain(`## Nests\n\nThey nest in trees ${link(1, "nests.example")} (one source). A colony is large ${link(2, "trees.example")} (one source).\n`);
    expect(report).not.toContain("4,711");
    expect(ended.counts.removed).toBe(1);
  });
  it("of the short answer are compared with the pages too", async () => {
    const t = await setUp();
    t.says.summary = () => ({ text: "Herons nest in tall trees [1]. There are 91,000 of them [1]. A colony holds 240 nests [2]." });
    const { ended, report } = await t.report();
    expect(report).toContain(`# The life of herons\n\nHerons nest in tall trees ${link(1, "nests.example")} (one source). A colony holds 240 nests ${link(2, "trees.example")} (one source).\n`);
    expect(ended.counts.removed).toBe(1);
  });
  it("that broke off at the limit of an answer are left out", async () => {
    const t = await setUp();
    t.writes({ Nests: `${"Herons nest in tall trees [1]. ".repeat(60)}A colony can ho` });
    expect((await t.report()).report).not.toContain("can ho");
  });
});

describe("a model that does not manage a step", () => {
  it("gives a section for each part, its facts as a list, and a short answer from the sections", async () => {
    const t = await setUp();
    for (const ask of ["outline", "write", "check", "summary"] as const) t.says[ask] = () => ({ text: "" });
    const { ended, report } = await t.report();
    expect(report).toContain(`## Where they nest\n\n- Herons nest in tall trees. ${link(1, "nests.example")}`);
    expect(report).toContain("## How large they are");
    expect(report).toMatch(/^# The life of herons\n\nHerons nest in tall trees\. .*Herons eat fish, frogs and young birds\. .*An adult weighs 1,500 grams\. .*\n\n## /);
    expect(ended.counts).toMatchObject({ sections: 3, sectionsDone: 3, removed: 0 });
  });
  it("lists the facts when none of its statements holds", async () => {
    const t = await setUp();
    t.says.write = () => ({ text: "Herons come from the moon [1]." });
    t.judges([[/moon/, "no"]]);
    const { ended, report } = await t.report();
    expect(report).not.toContain("moon");
    expect(report).toContain("- An adult weighs 1,500 grams.");
    expect(ended.counts.removed).toBe(3);
  });
  it("uses each fact once and no fact that there is not", async () => {
    const t = await setUp();
    t.says.outline = () => json({ sections: [{ heading: "One", facts: [1, 1, 99, 0] }, { heading: "Two", facts: [1] }, { heading: " ", facts: [2] }, { heading: "Three", facts: [3] }] });
    t.says.write = () => ({ text: "" });
    const { report } = await t.report();
    expect([...report.matchAll(/^## (.*)$/gm)].map((match) => match[1])).toEqual(["One", "Three", "Sources"]);
    expect(report.match(/Herons nest in tall trees\./g)).toHaveLength(1);
  });
});

describe("when time ends", () => {
  it("after two sections, the report has those two and says what could not be found", async () => {
    const t = await setUp();
    const { write } = t.says;
    t.writes({ Nests: "Herons nest in tall trees [1]. They number 5,150 [1]." });
    const wanted = t.says.write;
    t.says.write = (request) => { t.at += 5 * minute; return (headingOf(request) === "Nests" ? wanted : write)(request); };
    const { ended, report } = await t.report();
    expect([...report.matchAll(/^## (.*)$/gm)].map((match) => match[1])).toEqual(["Nests", "Food", "What could not be found", "Sources"]);
    expect(report).toContain("## What could not be found\n\n- How large they are\n");
    expect(report).toContain("The time was up before every section was written and every statement was checked");
    // Code still looks at the figures.
    expect(report).not.toContain("5,150");
    expect([t.requests("check").length, t.requests("summary").length]).toEqual([0, 0]);
    expect(ended.counts).toMatchObject({ sections: 3, sectionsDone: 2, removed: 1 });
  });
  it("before anything was written, it lists the facts", async () => {
    const t = await setUp();
    const { outline } = t.says;
    t.says.outline = (request) => { t.at += 11 * minute; return outline(request); };
    const { report } = await t.report();
    expect(report).toContain(`## Size\n\n- An adult weighs 1,500 grams. ${link(5, "size.example")}`);
    expect(t.requests("write")).toEqual([]);
  });
  it("a part of which only one thing is known is named", async () => {
    const t = await setUp();
    t.net.site("wings.example", () => ({ status: 404 }));
    expect((await t.report()).report).toContain("## What could not be found\n\n- How large they are\n");
  });
});

describe("the files of the project", () => {
  async function project() {
    const t = await setUp(), { projects } = t.server.core.services;
    const projectId = (await t.ada.call("projects.create", { name: "Birds" })).id;
    const add = (name: string, text: string) => projects.addFile(t.space, projectId, name, Buffer.from(text));
    return { ...t, t, projectId, add };
  }
  it("stand with a letter, pass against their own passage, and are used only after the last search", async () => {
    const { t, projectId, add } = await project();
    await add("plan.txt", "We count where herons nest every March. Our own colony has 612 nests at the lake.");
    t.writes({ Nests: "The colony at the lake has 612 nests [A]. It will have 9,340 nests [A]. Herons nest in tall trees [1][A]." });
    const { report } = await t.report({ projectId, useProject: true });
    expect(report).toContain("The colony at the lake has 612 nests [A] (one source). Herons nest in tall trees");
    expect(report).not.toContain("9,340");
    expect(report).toMatch(/\n- \[A\] plan\.txt\n/);
    for (const ask of ["plan", "search", "read", "gaps"] as const) for (const request of t.requests(ask)) expect(JSON.stringify(request)).not.toMatch(/612|plan\.txt/);
    expect(asked(t.requests("outline")[0] as FakeRequest)).toMatch(/\(part 1\) We count where herons nest [^\n]* \[A\]/);
    expect(t.requests("check").map(asked).join("\n")).toContain("Our own colony has 612 nests at the lake.");
  });
  it("answer alone when no page did, and otherwise the reason is said", async () => {
    const { t, projectId, add } = await project();
    webOf(t.server.core.services).adapters = [{ ...searchFor(), search: async () => [] }];
    const none = await t.reaches((await t.start({ projectId, useProject: true })).id, "failed");
    expect(none.problem).toBe("The searches found no pages. Try the question in other words.");
    await add("plan.txt", "Our own colony of herons has 612 nests at the lake.");
    for (const ask of ["outline", "write"] as const) t.says[ask] = () => ({ text: "" });
    t.says.summary = () => ({ text: "There are 612 nests [A]." });
    await t.ada.call("research.resume", { id: none.id });
    const report = await t.reportOf(await t.reaches(none.id, "finished"));
    expect(report).toContain("There are 612 nests [A] (one source).");
    expect(report).toContain("The searches found no pages. Try the question in other words.");
    expect(report).toContain("from 0 pages.");
  });
  it("do not keep research that was finished too early from going on", async () => {
    const { t, projectId } = await project();
    let hold: (() => void) | undefined;
    webOf(t.server.core.services).adapters = [{ ...searchFor(), search: async (...given) => { await new Promise<void>((resolve) => { hold = resolve; }); return searchFor(t.sent).search(...given); } }];
    const { id } = await t.start({ projectId, useProject: true });
    await expect.poll(() => hold, { timeout: 15_000 }).toBeDefined();
    await t.ada.call("research.finishNow", { id });
    hold?.();
    await t.reaches(id, "failed");
    webOf(t.server.core.services).adapters = [searchFor(t.sent)];
    await t.ada.call("research.resume", { id });
    expect(await t.reportOf(await t.reaches(id, "finished"))).toContain("## Size");
  });
});

describe("the chat after it", () => {
  it("reads the report as a source, and asks before an MCP tool that is allowed", async () => {
    const t = await setUp(), { services } = t.server.core;
    const mcp = await startLooksAndPosts();
    cleanup.push(mcp.close);
    await t.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await t.ada.call("server.settings", {})).allowedPrivate, new URL(mcp.url).host] });
    const { id: connector } = await t.ada.confirmed("connectors.save", { name: "Board", scope: "personal", transport: { type: "remote", url: mcp.url, headers: {}, secretHeaders: [], clientId: "" } });
    const state = async () => (await t.ada.call("connectors.list", {})).find((each) => each.id === connector);
    await t.ada.confirmed("connectors.enable", { id: connector, enabled: true });
    await expect.poll(async () => (await state())?.state, { timeout: 10_000 }).toBe("needs-consent");
    await t.ada.confirmed("connectors.consent", { id: connector, consent: (await state())?.consent as string });
    await expect.poll(async () => (await state())?.state, { timeout: 10_000 }).toBe("ready");
    services.connectors.setTool(t.space.id, connector, "post", "allow");

    const { ended: { conversationId: id } } = await t.report();
    const calls = (name: string, args: unknown) => { t.chat = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name, args }] }); };
    const read = async (path: string, conversationId = id) => { calls("read", { path }); return results(await t.ada.say(conversationId, "Look at the report")).at(-1); };
    const found = await read("/web/report-1");
    expect(found).toMatchObject({ ok: true, summary: expect.stringMatching(/^read research report 1, lines 1 to \d+ of \d+$/) as string });
    expect(found?.text).toMatch(/^<source name="research report 1">\n1\t# The life of herons\n/);
    expect(await read("/web/report-2")).toMatchObject({ ok: false, text: "There is no research report 2 in this conversation." });
    // It needs no network, and goes along to a copy.
    await t.ada.confirmed("web.saveSettings", { provider: "none", pages: false });
    expect((await read("/web/report-1"))?.ok).toBe(true);
    const fork = await t.ada.call("conversations.fork", { id });
    expect((await read("/web/report-1", fork.id))?.text).toContain("The life of herons");

    calls("call_tool", { name: "board.post", arguments: { text: "herons" } });
    await t.ada.call("conversations.send", { id, text: "Post it" });
    await expect.poll(async () => (await t.ada.call("conversations.open", { id })).pending[0]?.kind, { timeout: 10_000 }).toBe("permission");
    expect(mcp.calls).toEqual([]);
  });
});
