import type { WebSource } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { sourcesInOrder, splitPageNumbers, withSources } from "./page-numbers.ts";

const known = new Set([3, 12]);
const source = (number: number, more: Partial<WebSource> = {}): WebSource => ({ number, address: `https://site${number}.example/page`, site: `site${number}.example`, title: `Page ${number}`, date: null, readAt: "2026-12-22T10:00:00.000Z", check: "ok", missing: [], quote: "", ...more });

describe("numbers of pages in a text", () => {
  it("are taken out one by one, and only those of pages the reply names", () => {
    expect(splitPageNumbers("It sails hourly [3][12]. Not [4], not [03], not [3a].", known)).toEqual(["It sails hourly ", 3, 12, ". Not [4], not [03], not [3a]."]);
    expect(splitPageNumbers("[3]", known)).toEqual([3]);
    expect(splitPageNumbers("Nothing here.", known)).toEqual(["Nothing here."]);
    expect(splitPageNumbers("[4][3]", known)).toEqual(["[4]", 3]);
  });
  it("are not places in a list, nor the text of a link that was not closed", () => {
    for (const text of ["items[3]", "row_[3]", "x2[3]", "[3](see there)", "a[1][3]", "\\[3]"]) expect(splitPageNumbers(text, known), text).toEqual([text]);
    // These languages put no space before them, and a figure alone is no name.
    expect(splitPageNumbers("船は毎時出る[3]。", known)).toEqual(["船は毎時出る", 3, "。"]);
    expect(splitPageNumbers("in 2026[3]", known)).toEqual(["in 2026", 3]);
    expect(splitPageNumbers("[3] (see there)", known)).toEqual([3, " (see there)"]);
  });
  it("are found quickly in a text made to be slow", () => {
    const began = performance.now();
    for (const text of ["[".repeat(200_000), "[3".repeat(100_000), `a${"1".repeat(200_000)}[3]`, `a${"[1]".repeat(70_000)}(`, `${"a1[3]".repeat(40_000)}`]) splitPageNumbers(text, known);
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe("what each number of a page shows", () => {
  const shown = (numbers: number[], ...sources: WebSource[]) => sourcesInOrder(numbers, sources).map(({ number, check, missing }) => [number, check, ...missing]);
  it("is only what is missing from its own sentence", () => {
    const three = source(3, { check: "missing", missing: ["1,240", "88"], places: { count: 4, doubts: [{ at: [1, 2], missing: ["1,240"] }, { at: [3], missing: ["88"] }] } });
    // Numbers of another page in between do not count.
    expect(shown([3, 12, 3, 3, 12, 3], three, source(12))).toEqual([[3, "ok"], [12, "ok"], [3, "missing", "1,240"], [3, "missing", "1,240"], [12, "ok"], [3, "missing", "88"]]);
  });
  it("is the same at each in a reply that was saved without the places", () => {
    expect(shown([3, 3], source(3, { check: "missing", missing: ["1,240"] }))).toEqual([[3, "missing", "1,240"], [3, "missing", "1,240"]]);
  });
  it("is the same at each when the page could not be read or does not exist", () => {
    expect(shown([3, 12, 3, 12], source(3, { check: "not-read" }), source(12, { check: "no-page" }))).toEqual([[3, "not-read"], [12, "no-page"], [3, "not-read"], [12, "no-page"]]);
  });
  it("is everything that is missing when the reply was drawn with more or fewer numbers than were checked", () => {
    const three = source(3, { check: "missing", missing: ["1,240"], places: { count: 2, doubts: [{ at: [1], missing: ["1,240"] }] } });
    for (const numbers of [[3], [3, 3, 3]]) expect(shown(numbers, three)).toEqual(numbers.map(() => [3, "missing", "1,240"]));
  });
});

describe("a copied reply", () => {
  it("ends with the pages that were read, each once and in their order", () => {
    const text = "It sails hourly [12], and on Sundays [3].";
    const sources = [source(12), source(3, { title: "Time\ntable *new*" }), source(12), source(4, { check: "not-read", readAt: "" }), source(9, { check: "no-page", address: "", readAt: "" })];
    expect(withSources(text, sources)).toBe(`${text}\n\nSources:\n\n[3] Time table \\*new\\*, https://site3.example/page, read on 2026-12-22\n[12] Page 12, https://site12.example/page, read on 2026-12-22`);
  });
  it("stays as it is without such pages, and names the site when a page has no title", () => {
    expect(withSources("Hello.", [])).toBe("Hello.");
    expect(withSources("Hello.", [source(4, { readAt: "" })])).toBe("Hello.");
    expect(withSources("Hello.", [source(3, { title: "" })])).toContain("[3] site3.example, https://");
  });
});
