import { expect, it } from "vitest";
import { strings } from "./strings.ts";

/** Every text, with the source of those that are made from values. */
const texts = (value: unknown): string[] => (typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [String(value)]);

it("says MCP server, never connector", () => {
  expect(texts(strings).filter((text) => /connector/i.test(text))).toEqual([]);
});
