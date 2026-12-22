import { describe, expect, it } from "vitest";
import { checkToolCall, looksLikeUnparsedCall, nearestNames, type ToolDefinition } from "./index.ts";

const tools: ToolDefinition[] = [
  { type: "function", function: { name: "read_file", description: "", parameters: { type: "object", properties: { path: { type: "string" }, line: { type: "integer" }, tags: { type: "array", items: { type: "string" } } }, required: ["path"], additionalProperties: false } } },
];
const check = (name: string, args: string) => checkToolCall({ id: "1", type: "function", function: { name, arguments: args } }, tools);

describe("checkToolCall", () => {
  it("passes a good call untouched", () => expect(check("read_file", '{"path":"a"}')).toEqual({ ok: true, name: "read_file", args: { path: "a" }, repaired: false }));
  it.each([["ReadFile", '{"path":"a"}'], ["functions.read_file", '{"path":"a"}'], ["read_file", '"{\\"path\\":\\"a\\"}"'], ["read_file", '```json\n{"path":"a"}\n```'],
    ["read_file", '{"path":"a"'], ["read_file", '{"path":"a",}'], ["read_file", '{"path":"a","line":null}']])("repairs %s %s", (name, args) => {
    expect(check(name, args)).toEqual({ ok: true, name: "read_file", args: { path: "a" }, repaired: true });
  });
  it("stays quick on a long run of spaces", () => {
    const start = performance.now();
    expect(check("read_file", `{"path":"a"${" ".repeat(50_000)}}`)).toMatchObject({ ok: true, args: { path: "a" } });
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("coerces values the schema types differently", () => expect(check("read_file", '{"path":"a","line":"5","tags":"[\\"x\\"]"}')).toMatchObject({ args: { line: 5, tags: ["x"] } }));
  it("does not turn a string argument into a number", () => expect(check("read_file", '{"path":"123"}')).toMatchObject({ args: { path: "123" } }));
  it("reports what is wrong", () => {
    expect(check("read_file", "{}")).toMatchObject({ ok: false, error: expect.stringContaining("path") });
    expect(check("raed_file", "{}")).toMatchObject({ ok: false, error: expect.stringContaining("read_file") });
    expect(check("read_file", "nope")).toMatchObject({ ok: false, error: expect.stringContaining("JSON") });
  });
});
it("suggests the nearest names", () => expect(nearestNames("weathr", ["calendar", "weather", "mail"])[0]).toBe("weather"));
describe("looksLikeUnparsedCall", () => {
  it.each(["<tool_call>{}", "Sure\n<function=read>", '{"name": "read", "arguments": {}}'])("sees %s", (t) => expect(looksLikeUnparsedCall(t)).toBe(true));
  it("ignores quoted syntax", () => expect(looksLikeUnparsedCall("Models write `<tool_call>` tags:\n```xml\n<tool_call>\n```")).toBe(false));
});
