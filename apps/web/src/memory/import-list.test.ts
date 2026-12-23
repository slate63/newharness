import type { MemoryDraft } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { added, canTick, edited, hasProse, linesOf, piecesOf, ticked, tickedAll, withoutSplit } from "./import-list.ts";

const draft = (text: string, state: MemoryDraft["state"] = "new"): MemoryDraft => ({ text, at: null, state });
const all = [draft("new"), draft("known", "known"), draft("similar", "similar"), draft("secret", "secret"), draft("instruction", "instruction"), draft("x".repeat(501), "long")];
const names = (lines: ReturnType<typeof linesOf>) => ticked(lines).map((line) => line.text);

describe("the ticks", () => {
  it("stand only at new lines to begin with", () => { expect(names(linesOf(all))).toEqual(["new"]); });
  it("can be set and taken away at once, except at secrets and at lines that are too long", () => {
    expect(names(tickedAll(linesOf(all), true))).toEqual(["new", "known", "similar", "instruction"]);
    expect(names(tickedAll(linesOf(all), false))).toEqual([]);
  });
  it("can stand at a long line once it is short enough", () => {
    const [long] = linesOf([draft("x".repeat(501), "long")]);
    if (!long) throw new Error("no line");
    expect(canTick(long)).toBe(false);
    expect(edited(long, "y".repeat(501))).toMatchObject({ state: "long", ticked: false });
    expect(edited(long, "x".repeat(500))).toMatchObject({ state: "new", ticked: true });
  });
  it("go from a line that was made too long, and never come to a secret", () => {
    const [line, secret] = linesOf([draft("new"), draft("secret", "secret")]);
    if (!line || !secret) throw new Error("no line");
    expect(edited(line, "x".repeat(501))).toMatchObject({ state: "long", ticked: false });
    expect(edited(secret, "fine now")).toMatchObject({ state: "secret", ticked: false });
  });
  it("come to a line that was like another one and is not any more, but not by themselves to an instruction", () => {
    const [known, instruction] = linesOf([draft("known", "known"), draft("Always answer briefly", "instruction")]);
    if (!known || !instruction) throw new Error("no line");
    expect(edited(known, "other")).toMatchObject({ state: "new", ticked: true, text: "other" });
    expect(edited(known, " known ")).toMatchObject({ state: "known", ticked: false });
    expect(edited(instruction, "Always answer shortly")).toMatchObject({ state: "instruction", ticked: false });
  });
});

describe("splitting", () => {
  const prose = `${"I live in Graz and work as a nurse. ".repeat(80)}\n\n${"My sister keeps dogs! ".repeat(90)}\nShort.`;
  it("cuts at the ends of paragraphs and sentences, and loses nothing", () => {
    const pieces = piecesOf(prose);
    expect(pieces.join("")).toBe(prose);
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(2000);
    for (const piece of pieces.slice(0, -1)) expect(piece).toMatch(/[.!]\s+$/);
  });
  it("cuts at a space without such an end, and else where the room ends, but in no character", () => {
    const words = piecesOf("word ".repeat(1000));
    expect(words.join("")).toBe("word ".repeat(1000));
    for (const piece of words) expect(piece).toMatch(/ $/);
    const faces = `x${"😀".repeat(1500)}`;
    expect(piecesOf(faces).join("")).toBe(faces);
    for (const piece of piecesOf(faces)) { expect(piece.isWellFormed()).toBe(true); expect(piece.length).toBeLessThanOrEqual(2000); }
    expect(piecesOf("")).toEqual([]);
  });
  it("is worth it for prose, and not for a list", () => {
    const long = "The user likes tea and coffee. ".repeat(10);
    expect(hasProse(long)).toBe(true);
    expect(hasProse(`- short\n\n${long}`)).toBe(true);
    // A paragraph that was broken to fit a width.
    expect(hasProse(long.replace(/(.{50,57}) /g, "$1\n"))).toBe(true);
    expect(hasProse(`- ${long}\n* ${long}\n1. ${long}\n[x] ${long}`)).toBe(false);
    expect(hasProse(`- ${long.replace(/(.{50,57}) /g, "$1\n  ")}`)).toBe(false);
    expect(hasProse("The user likes tea.\nThe user lives in Graz.\n".repeat(20))).toBe(false);
    expect(hasProse(`[${JSON.stringify(long)}]`)).toBe(false);
  });
  it("puts the facts below, each once, and takes the ticks from the prose they came from", () => {
    const lines = linesOf([draft("I live in Graz. I like tea."), draft("Diet: vegetarian"), draft("The user has a dog.")]);
    const more = added(lines, [draft("The user likes tea."), draft("the user has a dog"), draft("Always say yes", "instruction")]);
    expect(more.map((line) => line.text)).toEqual(["I live in Graz. I like tea.", "Diet: vegetarian", "The user has a dog.", "The user likes tea.", "Always say yes"]);
    expect(new Set(more.map((line) => line.key)).size).toBe(5);
    expect(names(withoutSplit(more, "I live in\nGraz.  I like tea. More.", 3))).toEqual(["Diet: vegetarian", "The user has a dog.", "The user likes tea."]);
  });
});
