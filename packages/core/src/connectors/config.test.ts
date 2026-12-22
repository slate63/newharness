import { afterEach, describe, expect, it, vi } from "vitest";
import { readConfig, readEntries } from "./config.ts";

const file = (servers: object) => JSON.stringify({ mcpServers: servers });
const only = (entry: unknown, key = "a") => readEntries(file({ [key]: entry }))[0];
afterEach(() => { vi.unstubAllEnvs(); });

describe("the entries of a workspace's file", () => {
  it("stay usable when another one is bad", () => {
    const entries = readEntries(file({ tickets: { url: "https://tickets.example/mcp" }, broken: { args: ["x"] }, db: { command: "npx", args: ["-y", "db-server"] } }));
    expect(entries.map(({ key, problem }) => [key, problem])).toEqual([["tickets", ""], ["broken", "It has neither a command nor an address."], ["db", ""]]);
    expect(entries.map(({ draft }) => draft?.transport.type)).toEqual(["remote", undefined, "program"]);
  });
  it.each([
    ["nothing", null], ["a number", 3], ["a list", []], ["a value without a text form", { command: "node", args: [{ toString: 1 }] }], ["an empty command", { command: "" }], ["a very long argument", { command: "node", args: ["x".repeat(5000)] }],
    ["a character no program can be given", { command: "node", args: ["a\0b"] }], ["a variable's name that sets another one", { command: "node", env: { "NODE_OPTIONS=--import=x": "" } }], ["a header's name that breaks the line", { url: "https://a.example/", headers: { "X\nY": "1" } }],
    ["an address that is none", { url: "nowhere" }], ["an address of a file", { url: "file:///etc/passwd" }],
  ])("are only marked when one is %s", (_what, entry) => {
    const text = file({ bad: entry, good: { command: "node" } });
    const [bad, good] = readEntries(text);
    expect(bad).toMatchObject({ key: "bad", draft: null, problem: expect.stringMatching(/\w/), hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(good).toMatchObject({ key: "good", problem: "" });
  });
  it("are read also when one is as deep as the file allows", () => {
    const deep = "[".repeat(60_000) + "]".repeat(60_000);
    expect(readEntries(`{"mcpServers":{"deep":{"command":"node","x":${deep}},"good":{"command":"node"}}}`).map(({ key, hash }) => [key, hash.length])).toEqual([["deep", 64], ["good", 64]]);
  });
  it("are read quickly also when one is full of variables that never end", () => {
    const from = performance.now();
    expect(only({ command: "node", args: ["${a:-".repeat(47_000)] })?.draft).toBeNull();
    expect(performance.now() - from).toBeLessThan(5000);
  });
  it("are none in a file that names no servers", () => { for (const text of ["{}", "null", "[]", '{"mcpServers":{}}', '{"mcpServers":[]}']) expect(readEntries(text)).toEqual([]); });

  it("cannot be read from a broken file, and the line is named", () => {
    const line = (text: string) => { try { readEntries(text); return "read"; } catch (error) { return (error as Error).message; } };
    expect(line('{"mcpServers": {\n"x":\n{"a": }\n}}')).toBe(".mcp.json is not valid JSON (line 3).");
    expect(line('// ours\n\n{\n"a": 1,\n}')).toBe(".mcp.json is not valid JSON (line 5).");
    expect(line('{\n"a": "b\n"}')).toBe(".mcp.json is not valid JSON (line 2).");
    expect(line('{\n"a": 01}')).toBe(".mcp.json is not valid JSON (line 2).");
    expect(line('{"a": 1')).toBe(".mcp.json is not valid JSON (line 1).");
    expect(line(`{"a": "\u007f${"x".repeat(200_000)}",\n"b": "${"y".repeat(50_000)}`)).toBe(".mcp.json is not valid JSON (line 2).");
    expect(line('{\n"a": "b\u0001"}')).toBe(".mcp.json is not valid JSON (line 2).");
    expect(line('{"a": " !#[]~\u007f\u009f\u{10ffff}\\"\\\\",\n"b": }')).toBe(".mcp.json is not valid JSON (line 2).");
    expect(line('{\n"a": "b\u001f"}')).toBe(".mcp.json is not valid JSON (line 2).");
    expect(line("")).toMatch(/^\.mcp\.json is not valid JSON/);
  });
  it("cannot be read from a file that is too large", () => {
    const many = (count: number) => file(Object.fromEntries(Array.from({ length: count }, (_, index) => [`s${index}`, { command: "node" }])));
    expect(readEntries(many(40))).toHaveLength(40);
    const words = ".mcp.json is too large to read here: at most 256 KB and 40 servers.";
    expect(() => readEntries(many(41))).toThrow(words);
    expect(() => readEntries(file({ a: { command: "node", note: "é".repeat(140_000) } }))).toThrow(words);
  });
});

describe("the hash of an entry", () => {
  const hash = (entry: object, key?: string) => only(entry, key)?.hash;
  it("changes with everything the file says of it, also what is not understood here", () => {
    const entry = { command: "npx", args: ["-y", "db"] };
    const all = [hash(entry), hash({ ...entry, trust: true }), hash({ ...entry, args: ["-y db"] }), hash({ ...entry, env: { API_KEY: "a" } }), hash({ ...entry, env: { API_KEY: "b" } }), hash(entry, "other")];
    expect(new Set(all).size).toBe(all.length);
  });
  it("does not change with spaces in the file, or with another entry", () => {
    const servers = { a: { command: "npx", args: ["-y", "db"] } };
    expect(readEntries(JSON.stringify({ mcpServers: servers }, null, 4))[0]?.hash).toBe(readEntries(file({ ...servers, b: { command: "x" } }))[0]?.hash);
  });
});

describe("the values an entry wants", () => {
  it("are asked for, and never taken from the server's own environment", () => {
    vi.stubEnv("TOKEN", "the-servers-own");
    const entry = only({ url: "https://a.example/mcp", headers: { Authorization: "Bearer ${TOKEN}" } });
    expect(entry?.draft?.wanted).toMatchObject([{ name: "TOKEN", initial: "", required: true, secret: true }]);
    expect(JSON.stringify(entry)).not.toContain("the-servers-own");
  });
  it("are named once each", () => {
    expect(only({ url: "https://a.example/${T}", headers: { X: "${T}", Y: "${T:-2}" } })?.draft?.wanted.map(({ name }) => name)).toEqual(["T"]);
  });
  it("leave out the path of the workspace, which stays in the draft", () => {
    const draft = only({ command: "npx", args: ["-y", "files"], env: { ROOT: "${workspaceFolder}", OTHER: "${CLAUDE_PROJECT_DIR:-.}/x", LEVEL: "${LEVEL:-2}" } })?.draft;
    expect(draft?.transport).toMatchObject({ environment: { ROOT: "${workspaceFolder}", OTHER: "${CLAUDE_PROJECT_DIR:-.}/x" } });
    expect(draft?.wanted.map(({ name }) => name)).toEqual(["LEVEL"]);
  });
  it("cannot be that path for a remote server", () => {
    for (const entry of [{ url: "https://a.example/${workspaceFolder}" }, { url: "https://a.example/", headers: { X: "${MY_PROJECT_DIR}" } }]) {
      expect(only(entry)).toMatchObject({ draft: null, problem: "It needs the path of a folder, which a remote server does not have." });
    }
  });
});

it("a file a person picks is read as before: one bad entry refuses it, and the path of a workspace is a value like others", () => {
  expect(() => readConfig(file({ a: { command: "node" }, b: {} }))).toThrow('The MCP server "b" has neither a command nor a url.');
  expect(() => readConfig("{")).toThrow("That is not valid JSON.");
  expect(readConfig(file({ a: { command: "node", args: ["${workspaceFolder}"], env: { API_KEY: "k" } } }))[0]?.wanted).toMatchObject([{ name: "workspaceFolder" }, { name: "API_KEY", initial: "k" }]);
});
