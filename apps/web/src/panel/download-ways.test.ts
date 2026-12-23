import { exportsOf, PanelType } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { waysOf } from "./download-ways.ts";
import { paperFor } from "./paper.ts";

const everything = Object.values(exportsOf).flat();
const names = (...of: Parameters<typeof waysOf>) => waysOf(...of).map(({ name }) => name);

describe("what an item can be downloaded as", () => {
  it("is only what can be made, and always its source", () => {
    for (const type of PanelType.options) expect(waysOf(type, [], []).map(({ way }) => way)).toEqual(["source"]);
    expect(names("markdown", ["md"], [])).toEqual(["Markdown"]);
    expect(names("markdown", ["md", "docx", "xlsx"], [])).toEqual(["Word", "Markdown"]);
    expect(names("diagram", ["md", "docx"], ["png"])).toEqual(["PNG", "Source"]);
  });
  it("stands in one order, whatever was built first", () => {
    const all = Object.fromEntries(PanelType.options.map((type) => [type, names(type, everything, ["png", "svg", "page", "pdf"])]));
    expect(all).toEqual({
      markdown: ["Word", "PDF", "Web page", "Markdown"], slides: ["PowerPoint", "PDF", "Markdown"], sheet: ["Excel", "CSV", "PDF", "Source"],
      svg: ["SVG", "PNG"], diagram: ["SVG", "PNG", "Source"], html: ["Web page", "PDF"], code: ["Source"],
    });
  });
});

it("takes the paper of the country", () => {
  expect(["en-US", "fr-CA", "en-GB", "cs", "de-DE"].map(paperFor)).toEqual(["letter", "letter", "a4", "a4", "a4"]);
});
