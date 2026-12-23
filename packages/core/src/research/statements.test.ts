import { describe, expect, it } from "vitest";
import { inPlaceOf, joined, type Statement, statementsOf, withoutCutEnd } from "./statements.ts";

const known = new Set(["1", "2", "A"]);
const texts = (text: string) => statementsOf(text, known).map((statement) => statement.text);
const without = (text: string, gone: RegExp) => joined(statementsOf(text, known).flatMap((statement) => (!gone.test(statement.text) ? [statement] : statement.row ? [] : [{ ...statement, text: "" }])));

describe("the statements of a text", () => {
  it("are its sentences with the marks behind them, of pages and of files", () => {
    expect(statementsOf("They nest [1][A]. They eat. [2] And [7] sleep [9].", known).map(({ text, names }) => [text, names])).toEqual([["They nest [1][A].", ["1", "A"]], ["They eat. [2]", ["2"]], ["And sleep.", []]]);
  });
  it("leave nothing out that would then not be looked at", () => {
    expect(texts("```\nIn a fence.\n```\n- An item.\n\n> A quote.\n\n~~~\nNever closed.")).toEqual(["In a fence.", "An item.", "> A quote.", "Never closed."]);
    expect(joined(statementsOf("Before.\n\n    code 1911\n\n[1]: https://x.example/\n\nAfter.", known))).not.toMatch(/1911|x\.example/);
  });
  it("tell headings, heads of tables and what leads to a list from what states something", () => {
    const given = statementsOf("## Food\n\nIt eats:\n\n| What | Share |\n|---|---|\n| Fish. Frogs | 35 [1] |", known);
    expect(given.map(({ text, framing }) => [text, framing])).toEqual([["Food", true], ["It eats:", true], ["| What | Share |", true], ["|---|---|", true], ["| Fish. Frogs | 35 [1] |", false]]);
  });
  it("make the same text again, and one without some of them", () => {
    for (const text of ["One [1]. Two.\n\nThree.", "Words:\n\n1. One.\n2. Two. More.\n\nEnd.", "| a | b |\n|---|---|\n| c | d |"]) expect(joined(statementsOf(text, known))).toBe(text);
    expect(without("One. Two. Three.", /One/)).toBe("Two. Three.");
    expect(without("One. Two.\n\nThree. Four.", /Three/)).toBe("One. Two.\n\nFour.");
    expect(without("Words:\n\n- One. More.\n- Two.", /One/)).toBe("Words:\n\n- More.\n- Two.");
    expect(without("Words:\n\n- One.\n- Two.", /One/)).toBe("Words:\n\n- Two.");
    expect(without("| a | b |\n|---|---|\n| c | d |\n| e | f |", /c/)).toBe("| a | b |\n|---|---|\n| e | f |");
  });
  it("lose an end that was cut off, but not a short one or the last of a list", () => {
    const long = "They nest in trees [1]. ".repeat(20);
    expect(withoutCutEnd(statementsOf(`${long}They al`, known), 200)).toHaveLength(20);
    expect(withoutCutEnd(statementsOf(`${long}They eat [2]`, known), 200)).toHaveLength(21);
    expect(withoutCutEnd(statementsOf("They nest.\n- Fish", known), 200)).toHaveLength(2);
  });
});

describe("a sentence written anew", () => {
  const old = (text: string) => statementsOf(text, known)[0] as Statement;
  it("keeps the marks of the old one and gets no others", () => {
    expect(inPlaceOf(old("They nest [1]."), "They\nrest.")?.text).toBe("They rest [1].");
    expect(inPlaceOf(old("They nest [1]."), "- They rest [2][1]")?.text).toBe("They rest [1].");
    expect(inPlaceOf(old("They nest."), "They rest [2].")?.text).toBe("They rest.");
  });
  it("is none when it says nothing, or no longer stands in its table", () => {
    for (const nothing of ["", " ", "[1]", "---"]) expect(inPlaceOf(old("They nest [1]."), nothing), nothing).toBeUndefined();
    expect(inPlaceOf(old("| Fish | 35 [1] |"), "Fish is 35.")).toBeUndefined();
    expect(inPlaceOf(old("| Fish | 35 [1] |"), "| Fish | some [1] |")?.text).toBe("| Fish | some [1] |");
  });
});
