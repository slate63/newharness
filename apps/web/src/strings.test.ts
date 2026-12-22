import { expect, it } from "vitest";
import { strings } from "./strings.ts";

/** Every text, with the source of those that are made from values. */
const texts = (value: unknown): string[] => (typeof value === "object" && value !== null ? Object.values(value).flatMap(texts) : [String(value)]);

/** What each wording file exports, by the name of the file. */
const files = Object.entries(import.meta.glob<Record<string, Record<string, unknown>>>("./strings/en/*.ts", { eager: true }))
  .map(([path, module]) => ({ part: path.replace(/^.*\/|\.ts$/g, ""), groups: Object.values(module) }));

it("says MCP server, never connector", () => {
  expect(texts(strings).filter((text) => /connector/i.test(text))).toEqual([]);
});

it("joins every wording file under its own name", () => {
  expect(files.length).toBeGreaterThan(0);
  for (const { part, groups } of files) {
    expect(groups, `${part}.ts exports one group of texts`).toHaveLength(1);
    // The words that every screen shares stand at the top, without a name in front.
    if (part === "common") expect(strings).toMatchObject(groups[0]!);
    else expect((strings as Record<string, unknown>)[part], `strings.${part}`).toBe(groups[0]);
  }
});

it("has no text in two files under the same key", () => {
  const keys = files.flatMap(({ part, groups }) => (part === "common" ? groups.flatMap((group) => Object.keys(group)) : [part]));
  expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  expect(Object.keys(strings).toSorted()).toEqual(keys.toSorted());
});
