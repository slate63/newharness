import { describe, expect, it } from "vitest";
import { type Fact, fileLetters, keepProven, markSingleSource, thinParts } from "./evidence.ts";

const fact = (given: Partial<Fact> = {}): Fact => ({ number: 1, part: 1, fact: "The ferry sails hourly.", copied: "the harbour ferry sails every hour", page: 3, site: "ferry.example", ...given });
const plan = { page: 0, site: "", file: "plan.pdf" };

describe("the facts that are kept", () => {
  const page = "# Times\n\nAll year “the harbour *ferry* sails [every hour](/web/3/4)” – and it doesn't wait. It carries 1,240 people. 港のフェリーは毎時間出発します。";
  const kept = (given: Partial<Fact>) => keepProven([fact(given)], (number) => (number === 3 ? page : "")).length === 1;

  it("have a passage that stands on their page, however its quotation marks, spaces and figures are written", () => {
    for (const copied of ["the harbour ferry sails every hour", "The harbour\n ferry  sails every hour.", "\"the harbour ferry sails every hour\" - and it doesn’t wait", "It carries 1.240 people. 港の", "harbour\u200b ferry sails every hour"]) expect(kept({ copied }), copied).toBe(true);
  });
  it("lose those with an invented passage, one of another page, or one of less than five words", () => {
    for (const copied of ["the harbour ferry never sails at all", "It carries 1,250 people. 港の", "ferry sails every hour", "", "… ... \"\"", "- - - - - -"]) expect(kept({ copied }), copied).toBe(false);
    expect(kept({ page: 4 })).toBe(false);
  });
  it("may leave something out of a passage, but not prove themselves with single words", () => {
    expect(kept({ copied: "the harbour ferry sails every hour … it doesn't wait" })).toBe(true);
    expect(kept({ copied: "the harbour ferry sails every hour … it always waits" })).toBe(false);
    expect(kept({ copied: "harbour ... wait ... people ... hour ... year" })).toBe(false);
  });
  it("count words also where they are written without spaces", () => {
    expect(kept({ copied: "港のフェリーは毎時間出発します" })).toBe(true);
    expect(kept({ copied: "港の" })).toBe(false);
  });
  it("hold everything from a file, and ask for each page once", () => {
    const asked: number[] = [], facts = [fact(), fact({ number: 2 }), fact({ ...plan, number: 3, copied: "" })];
    expect(keepProven(facts, (number) => { asked.push(number); return page; })).toEqual(facts);
    expect(asked).toEqual([3]);
  });
});

describe("the parts that need more", () => {
  it("are those without two facts from two sites, where a file counts as a site", () => {
    const facts = [
      fact({ part: 1 }), fact({ part: 1, page: 4 }), fact({ part: 2 }), fact({ part: 2, page: 5, site: "boats.example" }),
      fact({ part: 3 }), fact({ part: 3, ...plan }), fact({ part: 4, ...plan }), fact({ part: 4, ...plan }), fact({ part: 9 }),
    ];
    expect(thinParts(facts, 5)).toEqual([1, 4, 5]);
  });
});

describe("statements that rest on one source", () => {
  const facts = [fact(), fact({ page: 4 }), fact({ page: 5, site: "boats.example" }), fact(plan), fact({ ...plan, file: "map.pdf" })];
  const marked = (text: string) => markSingleSource(text, facts);

  it("say so behind their numbers", () => {
    expect(marked("It sails hourly [3]. It costs 5 crowns [3][5]. It is red.[4] It rests on Sundays [3], as they say [4].")).toBe("It sails hourly [3] (one source). It costs 5 crowns [3][5]. It is red.[4] (one source) It rests on Sundays [3], as they say [4] (one source).");
  });
  it("count a file as a site, with letters in the order in which the files come up", () => {
    expect([...fileLetters(facts)]).toEqual([["plan.pdf", "A"], ["map.pdf", "B"]]);
    expect(marked("It is planned [A]. So it is. [B] It is old [A][B]. It is new [3][A].")).toBe("It is planned [A] (one source). So it is. [B] (one source) It is old [A][B]. It is new [3][A].");
  });
  it("are found in lists and tables, and not in code or behind numbers of no fact", () => {
    expect(marked("- One [3]\n- Two [5]\n\n| a [4] | b |")).toBe("- One [3] (one source)\n- Two [5] (one source)\n\n| a [4] (one source) | b |");
    for (const text of ["`a = [3]`", "```\n[3]\n```", "list[3]", "[3](https://example.org/)", "It is [9]. It is [C].", ""]) expect(marked(text), text).toBe(text);
  });
  it("are told by the code alone, however often it looks", () => {
    expect(marked("It sails [3][5] (one source). It rests [3] (One source).")).toBe("It sails [3][5]. It rests [3] (one source).");
    expect(marked(marked("It sails [3]."))).toBe("It sails [3] (one source).");
  });
});

it("nothing takes long, whatever a text is made of", () => {
  for (const piece of ["[3]", "[A] ", "`", "`` ` ", "a. ", "[", "] (one source", "]  ", "“", "... ", "a", " "]) {
    const text = piece.repeat(Math.ceil(60_000 / piece.length)), began = performance.now();
    markSingleSource(text, [fact()]);
    keepProven([fact({ copied: text })], () => text);
    expect(performance.now() - began, JSON.stringify(piece)).toBeLessThan(5000);
  }
}, 60_000);
