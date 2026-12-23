import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { baseInstructions } from "../../../packages/core/src/conversation/instructions.ts";
import { learnRatio, tokensFor } from "../../../packages/core/src/conversation/tokens.ts";
import type { ToolDefinition } from "../../../packages/runtime/src/index.ts";
import { type SentBeforeTheFirstWord, startEveryTool } from "../../fixtures/tool-definitions.ts";

/** What each part may take, in tokens. Every message of every conversation pays for it, so a part that grows takes the room from another, not from the person. */
const shares = {
  read: 160, find: 215, panel: 500, call_tool: 135, run: 185, edit: 130, write: 120, delegate: 360,
  search: 120, todo: 120, activate_skill: 100, ask_user: 110, note: 125,
};
const allTools = { chat: 1600, agent: 2400 };
const base = { chat: 400, agent: 600 };

// The shares were measured at about four characters a token, which is what the scripted model reports. A ratio learned
// while the server runs moves a little with every request, so this one is fixed under a name of its own.
const measure = "prompt-budget";
learnRatio(measure, 1_000_000, 252_000);
const tokens = (text: string) => tokensFor(text.length, measure);
const size = (definitions: ToolDefinition | ToolDefinition[]) => tokens(JSON.stringify(definitions));

/** The definitions that take more than their share, or have none. */
const tooLong = (definitions: ToolDefinition[]) => definitions.flatMap((definition) => {
  const { name } = definition.function;
  const share = (shares as Record<string, number>)[name];
  const taken = size(definition);
  return share !== undefined && taken <= share ? [] : [`${name} takes ${taken} of ${share ?? "no share"}`];
});

let sent: SentBeforeTheFirstWord;
beforeAll(async () => { sent = await startEveryTool(); }, 60_000);

describe("what the assistant is told before the first word", () => {
  it("has eight tools in a chat and thirteen in agent work", () => {
    const names = (definitions: ToolDefinition[]) => definitions.map((definition) => definition.function.name).sort();
    expect(names(sent.chat.tools)).toEqual(["activate_skill", "ask_user", "call_tool", "find", "note", "panel", "read", "run"]);
    expect(names(sent.agent.tools)).toEqual(Object.keys(shares).sort());
  });
  it.each(["chat", "agent"] as const)("keeps every tool within its share: %s", (kind) => {
    expect(tooLong(sent[kind].tools)).toEqual([]);
  });
  it.each(["chat", "agent"] as const)("keeps all the tools together within their room: %s", (kind) => {
    expect(size(sent[kind].tools)).toBeLessThanOrEqual(allTools[kind]);
  });
  it.each(["chat", "agent"] as const)("keeps the base instructions within their room: %s", (kind) => {
    expect(sent[kind].system.startsWith(baseInstructions(kind, undefined, "search"))).toBe(true);
    for (const web of ["none", "pages", "search"] as const) expect(tokens(baseInstructions(kind, undefined, web)), web).toBeLessThanOrEqual(base[kind]);
  });
  it("tells only a chat that its files get a download button", () => {
    const run = (kind: "chat" | "agent") => sent[kind].tools.find((definition) => definition.function.name === "run")?.function.description;
    expect(run("chat")).toContain("Files you make in /workspace are shown to the user with a download button. Name them in your reply.");
    expect(run("agent")).not.toContain("download");
  });
  it("grows by little for the web", () => {
    const before = JSON.parse(readFileSync(join(import.meta.dirname, "../../fixtures/begin-without-web.json"), "utf8")) as { tools: ToolDefinition[] };
    const growth = (name: string) => { const [now, then] = [sent.chat.tools, before.tools].map((tools) => size(tools.filter((tool) => tool.function.name === name))) as [number, number]; return now - then; };
    expect(growth("find")).toBeGreaterThan(0);
    expect(growth("find")).toBeLessThanOrEqual(36);
    expect(growth("read")).toBeGreaterThan(0);
    expect(growth("read")).toBeLessThanOrEqual(20);
  });
  it("names a tool that grew past its share, and one that has none", () => {
    const [read] = sent.chat.tools.filter((definition) => definition.function.name === "read") as [ToolDefinition];
    const grown = { ...read, function: { ...read.function, description: "word ".repeat(200) } };
    const unknown = { ...read, function: { ...read.function, name: "browse" } };
    expect(tooLong([read, grown, unknown])).toEqual([expect.stringMatching(/^read takes \d+ of 160$/), expect.stringMatching(/^browse takes \d+ of no share$/)]);
  });
});
