import { describe, expect, it } from "vitest";
import { argument, changeFacts, connectorCall, delegateFacts, describeCall, goneFacts, handedOn, helperReports, panelFacts, runFacts, toolGave } from "./describe-call.ts";

const call = (args: string) => describeCall({ id: "1", name: "run", arguments: args });
describe("facts about a command", () => {
  it("reads what is there and survives what is not", () => {
    expect(runFacts({ exitCode: 2, handle: "b1", outputPath: "/tmp/o", command: "x" })).toEqual({ exitCode: 2, handle: "b1", outputPath: "/tmp/o", notAllowed: false, timedOut: false, inShell: false });
    expect(runFacts({ notAllowed: true, timedOut: "yes" })).toMatchObject({ notAllowed: true, timedOut: false });
    expect(runFacts(undefined)).toEqual({ exitCode: null, handle: "", outputPath: "", notAllowed: false, timedOut: false, inShell: false });
    expect([runFacts({ engine: "built-in" }).inShell, runFacts({ engine: "sandbox" }).inShell]).toEqual([true, false]);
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
  it("say which file was deleted, or moved and where to", () => {
    expect(goneFacts({ path: "/workspace/a.ts", removed: true, diff: "-x" })).toEqual({ path: "a.ts", to: null });
    expect(goneFacts({ path: "/workspace/a.ts", movedTo: "/workspace/sub/b.ts" })).toEqual({ path: "a.ts", to: "sub/b.ts" });
    for (const detail of [undefined, { removed: true }, { path: "a.ts" }, { path: "a.ts", diff: "+x", created: true }, { path: "a.ts", removed: "yes" }]) expect(goneFacts(detail)).toBeNull();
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

describe("what a tool gave beside its words", () => {
  const links = (...uris: string[]) => toolGave({ links: uris.map((uri, index) => ({ key: `k${index}`, connectorId: "c", uri, title: `Link ${index}` })) }).links;
  it("shows an address whole, and opens only one of a page", () => {
    expect(links("https://a.example/plan?x=1#top", "notes://1", "javascript:alert(1)", "data:text/html,<p>x", "file:///etc/passwd", "no address")).toEqual([
      { key: "k0", title: "Link 0", address: "https://a.example/plan?x=1#top", opens: true }, { key: "k1", title: "Link 1", address: "notes://1", opens: false },
      { key: "k2", title: "Link 2", address: "javascript:alert(1)", opens: false }, { key: "k3", title: "Link 3", address: "data:text/html,<p>x", opens: false },
      { key: "k4", title: "Link 4", address: "file:///etc/passwd", opens: false }, { key: "k5", title: "Link 5", address: "no address", opens: false },
    ]);
  });
  it("lets no address pass for another", () => {
    // The first letter is a Cyrillic one, the second address begins with a name to sign in with, and the third turns its own end around.
    expect(links("https://\u0430pple.example/", "https://bank.example@other.example/", "https://a.example/\u202Egpj.exe").map(({ address, opens }) => [address, opens])).toEqual([
      ["https://xn--pple-43d.example/", true], ["https://bank.example@other.example/", false], ["https://a.example/%E2%80%AEgpj.exe", true],
    ]);
  });
  it("copes with anything else in its place", () => {
    for (const detail of [undefined, null, "x", {}, { links: "x", forUser: 3 }, { links: [3, null, {}, { key: "k", uri: 1, title: "t" }] }]) expect(toolGave(detail)).toEqual({ links: [], forUser: "" });
    expect(toolGave({ forUser: "Only for you." }).forUser).toBe("Only for you.");
  });
});

describe("side-panel results", () => {
  it("needs an item, and copes without a version", () => {
    expect(panelFacts({ itemId: "i1", version: 2 })).toEqual({ itemId: "i1", version: 2, title: "" });
    expect(panelFacts({ itemId: "i1" })).toEqual({ itemId: "i1", version: null, title: "" });
    expect(panelFacts({ itemId: "i1", version: 2, title: "Plan" })).toMatchObject({ title: "Plan" });
    for (const detail of [undefined, null, {}, { itemId: 3 }, { itemId: "i1", version: 2, read: true }]) expect(panelFacts(detail)).toBeNull();
  });
});

describe("describing a tool call", () => {
  it("shows the telling argument, and a lone text argument as itself", () => {
    expect(call('{"command":"ls -la\\npwd"}')).toEqual({ subject: "ls -la", pretty: "ls -la\npwd", language: "" });
    expect(call('{"kind":"memory","query":"tea"}')).toEqual({ subject: "tea", pretty: '{\n  "kind": "memory",\n  "query": "tea"\n}', language: "json" });
  });
  it("survives arguments that are not an object", () => {
    expect(call("{broken")).toEqual({ subject: "", pretty: "{broken", language: "json" });
    expect(call("3")).toEqual({ subject: "", pretty: "3", language: "json" });
    expect(call("{}")).toEqual({ subject: "", pretty: "{}", language: "json" });
  });
});
