import { describe, expect, it } from "vitest";
import { argument, changeFacts, connectorCall, delegateFacts, describeCall, handedOn, helperReports, panelFacts, runFacts } from "./describe-call.ts";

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
    expect(delegateFacts({ task: "look", turns: 3 })).toEqual({ task: "look", turns: 3 });
    expect(delegateFacts(undefined)).toBeNull();
  });
  it("lists what was handed on and what came back, and survives what cannot be read", () => {
    const call = (args: string) => handedOn({ id: "1", name: "delegate", arguments: args });
    expect(call('{"tasks":[{"id":"a","helper":"scout","task":"look"},{"id":"b","helper":"builder","task":"make","needs":["a",3],"files":["x.ts"],"check":"it runs"},4]}')).toEqual([
      { id: "a", helper: "scout", task: "look", needs: [], files: [], check: "" }, { id: "b", helper: "builder", task: "make", needs: ["a"], files: ["x.ts"], check: "it runs" },
    ]);
    for (const args of ["{", "3", '{"task":"x"}', '{"tasks":"x"}']) expect(call(args)).toEqual([]);
    expect(helperReports({ reports: [{ id: "a", state: "done", text: "Found.", turns: 2, cut: true }, { id: "b", state: "skipped", text: "Not started." }, { id: "c" }] })).toEqual([{ id: "a", state: "done", text: "Found.", turns: 2, cut: true }, { id: "b", state: "skipped", text: "Not started.", turns: 0, cut: false }]);
    for (const detail of [undefined, { reports: "x" }, { task: "x", turns: 1 }]) expect(helperReports(detail)).toEqual([]);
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
