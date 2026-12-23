import { describe, expect, it } from "vitest";
import { citedPages, doubtsIn, sentencesOf } from "./citations.ts";
import { alike, closest, missingFrom } from "./compare-text.ts";

const numbers = (text: string) => citedPages(text).map(({ number }) => number);

describe("what a sentence says that is not on its page", () => {
  it("is none of its figures when only their marks differ", () => {
    expect(missingFrom("It costs 1.240 euros", "Price: 1,240 €")).toEqual([]);
    expect(missingFrom("It costs 1.240 euros", "Price: 1,250 €")).toEqual(["1.240"]);
    for (const written of ["1240", "1,240", "1 240", "1\u00a0240", "1\u202f240", "1'240", "1’240"]) expect(missingFrom("It costs 1.240 euros", `Price: ${written} €`), written).toEqual([]);
    expect(missingFrom("It is 1,5 km and 1.240.000,50 crowns", "1.5 km, 1,240,000.50 crowns")).toEqual([]);
    expect(missingFrom("It is 0,125", "0.125")).toEqual([]);
  });

  it("is every figure of two or more digits that is nowhere on it, once and as it was written", () => {
    expect(missingFrom("From 14:30 to 17:45, 3 boats carry 1 250 people in 2026, 1 250 at most", "At 14:30 the boats leave. 2026")).toEqual(["17", "45", "1 250"]);
    expect(missingFrom("All 124 of them", "1240 and 5124")).toEqual(["124"]);
    expect(missingFrom("On line 12, 240 people", "Line 12 240 people")).toEqual([]);
    expect(missingFrom("On 22.12.2026 it sails", "22 December 2026")).toEqual(["22.12.2026"]);
    expect(missingFrom("On 02.12.2026 it sails", "Date: 2026-12-02")).toEqual([]);
    expect(missingFrom("On 22 12 it sails", "Date: 22.12.2026")).toEqual([]);
  });

  it("does not count the numbers of pages, of a list, or in addresses, neither in the sentence nor on the page", () => {
    expect(missingFrom("12. The [boat](https://example.org/2031) sails [34][56], see https://example.org/77", "The boat sails")).toEqual([]);
    expect(missingFrom("It has 77 seats", "[Seats](/web/3/77)")).toEqual(["77"]);
  });

  it("is a passage in quotation marks of three words or more, whatever the marks look like", () => {
    const page = "He said: \"The harbour *ferry* sails [every hour](/web/3/4), and it doesn't wait\" - always.";
    for (const said of ["“The harbour ferry sails every hour”", "„the harbour ferry sails every hour.“", "«\u00a0The harbour ferry sails every hour\u00a0»", "»The harbour ferry sails every hour,« he said", "\"harbour ferry … doesn’t wait\"", "‘it doesn’t wait’", "\"it doesn't wait” – always"]) expect(missingFrom(`It says ${said}`, page), said).toEqual([]);
    expect(missingFrom("It says “the ferry never sails” and \"no way\"", page)).toEqual(["the ferry never sails"]);
    expect(missingFrom("The boats' crew saw that the dogs' home was shut", page)).toEqual([]);
    // What stands between two quotations is none.
    expect(missingFrom("“harbour ferry sails” is what they wrote “every hour, and”", page)).toEqual([]);
    expect(missingFrom("\"harbour ferry sails.\" is what they wrote \"every hour, and\"", page)).toEqual([]);
  });

  it("is found in a moment, whatever the text is made of", () => {
    const pieces = ["1.240 ", "1,1", "\"a ", "“", "'a", "](", "](a", "[1]", "[1](", "`", "`` ` ", " ", "\u00a0", ". ", ".", "1 111 ", "https://", "*", "a. 1 ", "> ", "- ", "\n", "[", "\\"];
    for (const piece of pieces) {
      const text = piece.repeat(Math.ceil(60_000 / piece.length)), began = performance.now();
      citedPages(text);
      missingFrom(text, text);
      expect(performance.now() - began, JSON.stringify(piece)).toBeLessThan(5000);
    }
  }, 60_000);
});

describe("texts that are compared", () => {
  it("have one kind of white space, quotation marks, dashes and marks in figures", () => {
    expect(alike(" „One“\u00a0–\n\t‘two’ — 1.240,50 «x» 1 240 000 ")).toBe("\"One\" - 'two' - 1240.50 \"x\" 1240000");
  });
  it("keep apart what is another figure", () => {
    expect(alike("1.24 and 1.2.3 and 12, 240 and 2026 100")).toBe("1.24 and 1.2.3 and 12, 240 and 2026 100");
  });
});

describe("the numbers of pages in a reply", () => {
  it("each go with the sentence they stand in or behind", () => {
    expect(citedPages("The ferry sails hourly [3]. It costs 1,240 crowns. [4][5] On Sundays it rests.[6] Dr. Hall agrees, e.g. here [7].")).toEqual([
      { sentence: "The ferry sails hourly [3].", number: 3 },
      { sentence: "It costs 1,240 crowns. [4][5]", number: 4 }, { sentence: "It costs 1,240 crowns. [4][5]", number: 5 },
      { sentence: "On Sundays it rests.[6]", number: 6 },
      { sentence: expect.stringContaining("Hall agrees, e.g. here [7].") as string, number: 7 },
    ]);
  });
  it("go with one point of a list, one row of a table, and the line before when they stand alone", () => {
    expect(citedPages("Prices:\n1. Adults pay 1,240 [3]\n2. Children pay\n   620 [4]\n\n| Dogs | 310 [5] |\n| Cats | 0 |\n\nBikes are **free.** [6] Not cars.\n\n[7]").map(({ sentence, number }) => [number, sentence])).toEqual([
      [3, "Adults pay 1,240 [3]"], [4, "Children pay\n   620 [4]"], [5, "| Dogs | 310 [5] |"], [6, "Bikes are **free.** [6]"], [7, "Not cars.\n\n[7]"],
    ]);
  });
  it("are none in code, behind a name, as a link or in what a link leads to", () => {
    for (const text of ["```\nsee [3]\n```", "~~~js\nx = [3]\n~~~", "- so:\n  ```\n  [3]\n  ```", "```\nnever closed [3]", "Use `a [3]` here", "Use ``a ` [3]`` here", "So:\n\n    [3]", "list[3]", "x2[3]", "a_[3]", "x[1][3]", "[3](https://example.org/)", "[3]: https://example.org/", "[0]", "[03]", "[2026]", "[^3]", "[x]"]) expect(numbers(text), text).toEqual([]);
    expect(numbers("Code:\n```\n[3]\n```\nIt sails [4] at `x` [5], in 2026[6] (or so)[7] and ` [8]")).toEqual([4, 5, 6, 7, 8]);
    expect(numbers("- one\n\n    still one [3]")).toEqual([3]);
  });
  it("stand right behind a word in a language that writes without spaces", () => {
    expect(citedPages("渡船票价为1,240克朗[3]。周日停运[4]。")).toEqual([{ sentence: "渡船票价为1,240克朗[3]。", number: 3 }, { sentence: "周日停运[4]。", number: 4 }]);
    expect(numbers("港のフェリー[3]。เรือออกทุกชั่วโมง[4]")).toEqual([3, 4]);
  });
  it("stay with a quotation of several sentences", () => {
    expect(citedPages("He wrote “It sails. It costs 1,240.” [3] So be it.")).toEqual([{ sentence: "He wrote “It sails. It costs 1,240.” [3]", number: 3 }]);
  });
});

describe("what a page does not hold of the sentences that name it", () => {
  const page = "It sails every hour. A ticket costs 1,250 crowns.";
  const doubts = (text: string) => doubtsIn(citedPages(text).map(({ sentence }) => sentence), page).map(({ at, missing }) => ({ at, missing }));
  it("belongs to the numbers of that sentence and to no other", () => {
    expect(doubts("It sails every hour [1]. A ticket costs 1,240 crowns [1].")).toEqual([{ at: [1], missing: ["1,240"] }]);
    expect(doubts("It has 88 seats [1]. A ticket costs 1,250 crowns [1]. It is 77 years old [1].")).toEqual([{ at: [0], missing: ["88"] }, { at: [2], missing: ["77"] }]);
    expect(doubts("It sails every hour [1].")).toEqual([]);
  });
  it("belongs to each number when a sentence names the page twice, and is said once for a sentence that is repeated", () => {
    expect(doubts("It sails [1]. It costs 1,240 crowns [1], not 1,250 [1]. It sails [1].")).toEqual([{ at: [1, 2], missing: ["1,240"] }]);
    expect(doubts("It has 88 seats [1]. It sails [1]. It has 88 seats [1].")).toEqual([{ at: [0, 2], missing: ["88"] }]);
  });
  it("is counted without the numbers in code", () => {
    expect(doubts("```\n[1]\n```\nUse `[1]`. It sails [1]. So `x[1]` and items[1]:\n\n    [1]\n\nIt costs 1,240 crowns [1].")).toEqual([{ at: [1], missing: ["1,240"] }]);
  });
});

describe("the sentences of a text", () => {
  it("are given as they were written, without blocks of code and marks of lists", () => {
    expect(sentencesOf("# Ferries\n\nThey sail\nhourly. The fare is 1.240 euros! Is it?\n\n```\nx. Y.\n```\n- One\n- Two")).toEqual(["Ferries", "They sail\nhourly.", "The fare is 1.240 euros!", "Is it?", "One", "Two"]);
    expect(sentencesOf(" \n")).toEqual([]);
  });
});

describe("the passage closest to a sentence", () => {
  const filler = "Nothing of note happened in the village that year. ".repeat(40);
  it("is the one that shares its rarest words, short and without the numbers of links", () => {
    const quote = closest("The harbour ferry costs 1.240 crowns [3].", `# Village\n\n${filler}\n\n${filler}The [harbour](/web/3/1) **ferry** costs 1,240 crowns. ${filler}\n\n${filler}`);
    expect(quote).toContain("The harbour ferry costs 1,240 crowns.");
    expect(quote.length).toBeLessThanOrEqual(300);
  });
  it("is empty when they share no word", () => { expect(closest("Quantum chromodynamics", filler)).toBe(""); });
});
