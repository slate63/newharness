import { describe, expect, it } from "vitest";
import { argument, changeFacts, connectorCall, delegateFacts, describeCall, namedFiles, panelFacts, runFacts } from "./describe-call.ts";

const call = (args: string) => describeCall({ id: "1", name: "run", arguments: args });
describe("facts about a command", () => {
  it("reads what is there and survives what is not", () => {
    expect(runFacts({ exitCode: 2, handle: "b1", outputPath: "/tmp/o", command: "x" })).toEqual({ exitCode: 2, handle: "b1", outputPath: "/tmp/o", notAllowed: false, timedOut: false });
    expect(runFacts({ notAllowed: true, timedOut: "yes" })).toMatchObject({ notAllowed: true, timedOut: false });
    expect(runFacts(undefined)).toEqual({ exitCode: null, handle: "", outputPath: "", notAllowed: false, timedOut: false });
    expect(argument({ id: "1", name: "run", arguments: '{"command":"ls","background":true}' }, "background")).toBe("");
    expect(argument({ id: "1", name: "run", arguments: "{" }, "command")).toBe("");
  });
});

describe("agent results", () => {
  it("need the facts they are drawn from", () => {
    expect(changeFacts({ path: "a", diff: "+x", created: true })).toEqual({ path: "a", diff: "+x", created: true });
    expect(changeFacts({ path: "a" })).toBeNull();
    expect(delegateFacts({ task: "look", turns: 3 })).toEqual({ task: "look", turns: 3, helper: "", files: [] });
    expect(delegateFacts({ task: "build", turns: 1, helper: "builder", files: ["src/a.ts", 4] })).toEqual({ task: "build", turns: 1, helper: "builder", files: ["src/a.ts"] });
    expect(delegateFacts(undefined)).toBeNull();
    const files = (args: string) => namedFiles({ id: "c", name: "delegate", arguments: args });
    expect(files('{"files":["src",4]}')).toEqual(["src"]);
    for (const args of ['{"files":"src"}', "{}", "null", "{"]) expect(files(args)).toEqual([]);
  });
});

describe("connector calls", () => {
  it("name the connector and the tool", () => {
    const made = (name: string) => ({ id: "1", name: "call_tool", arguments: JSON.stringify({ name }) });
    expect(connectorCall(made("x"), { connector: "Notes", tool: "search" })).toEqual({ connector: "Notes", tool: "search" });
    expect(connectorCall(made("notes__find_page"), undefined)).toEqual({ connector: "notes", tool: "find_page" });
    expect(connectorCall(made("search"), null)).toEqual({ connector: "", tool: "search" });
  });
});

describe("side-panel results", () => {
  it("needs an item, and copes without a version", () => {
    expect(panelFacts({ itemId: "i1", version: 2 })).toEqual({ itemId: "i1", version: 2 });
    expect(panelFacts({ itemId: "i1" })).toEqual({ itemId: "i1", version: null });
    for (const detail of [undefined, null, {}, { itemId: 3 }]) expect(panelFacts(detail)).toBeNull();
  });
});

describe("describing a tool call", () => {
  it("shows the telling argument, and a lone text argument as itself", () => {
    expect(call('{"command":"ls -la\\npwd"}')).toEqual({ subject: "ls -la", pretty: "ls -la\npwd" });
    expect(call('{"kind":"memory","query":"tea"}')).toEqual({ subject: "tea", pretty: '{\n  "kind": "memory",\n  "query": "tea"\n}' });
  });
  it("survives arguments that are not an object", () => {
    expect(call("{broken")).toEqual({ subject: "", pretty: "{broken" });
    expect(call("3")).toEqual({ subject: "", pretty: "3" });
    expect(call("{}")).toEqual({ subject: "", pretty: "{}" });
  });
});
