import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const web = new URL("../../../apps/web/", import.meta.url);
const css = readFileSync(new URL("src/styles/base.css", web), "utf8");
const more = css.indexOf("@media (prefers-contrast: more)");
const declared = (text: string) => new Map([...text.matchAll(/--([a-z-]+): ([^;]+);/g)].map((match) => [match[1] ?? "", match[2] ?? ""]));
const usual = declared(css.slice(0, more));
const strong = new Map([...usual, ...declared(css.slice(more, css.indexOf("\n}", more)))]);

/** The six digits a name stands for in one theme, following names that point at others. */
function colour(names: Map<string, string>, name: string, dark: boolean): string {
  const value = names.get(name) ?? "";
  const other = /^var\(--([a-z-]+)\)$/.exec(value)?.[1];
  if (other) return colour(names, other, dark);
  const pair = /^light-dark\(#([0-9a-f]{6}), #([0-9a-f]{6})\)$/.exec(value);
  if (!pair) throw new Error(`--${name} is not a pair of plain colours: ${value}`);
  return (dark ? pair[2] : pair[1]) ?? "";
}
const channels = (hex: string) => [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
function brightness(hex: string): number {
  const [r = 0, g = 0, b = 0] = channels(hex).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(one: string, two: string): number {
  const [low = 0, high = 0] = [brightness(one), brightness(two)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

const surfaces = ["page", "side", "raised", "sunken", "hover", "accent-soft"];
const soft = ["danger-soft", "warn-soft", "ok-soft"];
const text: [string, string[]][] = [
  ["text", [...surfaces, ...soft]], ["muted", [...surfaces, ...soft]], ["accent", [...surfaces, ...soft]], ["accent-text", ["accent-strong"]],
  ["danger", [...surfaces, "danger-soft"]], ["warn", [...surfaces, "warn-soft"]], ["ok", [...surfaces, "ok-soft"]],
];
const code = ["code-keyword", "code-string", "code-number", "code-name", "code-tag", "code-comment"];
const underCode = ["page", "raised", "sunken", "accent-soft", "ok-soft", "danger-soft"];
const edges: [string, string[]][] = [["edge", surfaces], ["accent", surfaces], ["accent-strong", surfaces], ["danger-strong", ["page", "side", "raised"]]];

describe.each([["usual", usual], ["more", strong]] as const)("colours with %s contrast", (_contrast, names) => {
  describe.each([["white", false], ["dark", true]] as const)("in the %s theme", (_theme, dark) => {
    const pairs = (list: [string, string[]][]) => list.flatMap(([front, backs]) => backs.map((back) => [front, back] as const));
    it.each(pairs(text))("%s is readable on %s", (front, back) => expect(ratio(colour(names, front, dark), colour(names, back, dark))).toBeGreaterThanOrEqual(4.5));
    it.each(pairs(code.map((name) => [name, underCode])))("%s is readable on %s", (front, back) => expect(ratio(colour(names, front, dark), colour(names, back, dark))).toBeGreaterThanOrEqual(4.5));
    it.each(pairs(edges))("%s stands out from %s", (front, back) => expect(ratio(colour(names, front, dark), colour(names, back, dark))).toBeGreaterThanOrEqual(3));
    it("white is readable on the danger button", () => expect(ratio("ffffff", colour(names, "danger-strong", dark))).toBeGreaterThanOrEqual(4.5));
    it.each([...surfaces, "text", "muted", "line", "edge", "accent", "accent-strong", "accent-text"])("%s has no tint", (name) => expect(new Set(channels(colour(names, name, dark))).size).toBe(1));
  });
});

it("gives the browser's own bars the colour of the page", () => {
  const html = readFileSync(new URL("index.html", web), "utf8");
  const bar = (scheme: string) => new RegExp(`name="theme-color" content="#([0-9a-f]{6})" media="\\(prefers-color-scheme: ${scheme}\\)"`).exec(html)?.[1];
  expect([bar("light"), bar("dark")]).toEqual([colour(usual, "page", false), colour(usual, "page", true)]);
});

it("gives code no colour but these six, and changes nothing else about it", () => {
  const rules = [...readFileSync(new URL("src/styles/code.css", web), "utf8").matchAll(/^\.(code-[a-z]+) \{ color: var\(--(code-[a-z]+)\); \}$/gm)].map((match) => [match[1], match[2]]);
  expect(rules).toEqual(code.map((name) => [name, name]));
});
