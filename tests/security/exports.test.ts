import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { presentation } from "../../packages/core/src/items/export/presentation.ts";
import type { ExportInput, Writer } from "../../packages/core/src/items/export/run-export.ts";
import { word } from "../../packages/core/src/items/export/word.ts";

/** Files made of items, read by programs that the image has for the assistant's own scripts, so that not only our own reader understands them. */
const folder = mkdtempSync(join(tmpdir(), "nh-exports-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

async function readBy(script: string, writer: Writer, input: Pick<ExportInput, "type" | "content" | "format">): Promise<unknown> {
  const { bytes } = await writer({ title: "Trip", language: "", paper: "a4", pictures: [], today: "2026-12-23", ...input });
  const file = join(folder, `made.${input.format}`);
  writeFileSync(file, bytes);
  return JSON.parse(execFileSync("python3", ["-c", script, file], { encoding: "utf8" }));
}

const readDocument = `
import json, sys
from docx import Document
made = Document(sys.argv[1])
print(json.dumps([[p.style.name, p.text] for p in made.paragraphs if p.style.name.startswith("Heading")] + [[c.text for c in r.cells] for r in made.tables[0].rows]))
`;
it("python-docx opens a Word file and finds its headings and its table", async () => {
  const content = "# One\n\n## Two\n\n### Three\n\n| Item | Cost |\n|---|---|\n| Tea | 3 |\n\nA word[^1] and $x^2$.\n\n[^1]: A note.\n";
  expect(await readBy(readDocument, word, { type: "markdown", format: "docx", content })).toEqual([["Heading 1", "One"], ["Heading 2", "Two"], ["Heading 3", "Three"], ["Item", "Cost"], ["Tea", "3"]]);
});

const readSlides = `
import json, sys
from pptx import Presentation
deck = Presentation(sys.argv[1])
print(json.dumps([{
    "title": slide.shapes.title.text, "layout": slide.slide_layout.name, "notes": slide.notes_slide.notes_text_frame.text if slide.has_notes_slide else "",
    "tables": [[[cell.text for cell in row.cells] for row in shape.table.rows] for shape in slide.shapes if shape.has_table],
    "places": [shape.placeholder_format.idx for shape in slide.placeholders],
} for slide in deck.slides]))
`;
it("python-pptx reads the titles, layouts, notes and tables of a presentation", async () => {
  const content = "# Trip & more\n\nIn spring\n\nNotes:\nSay *hello*.\n---\n# Cost\n\n| Item | Euros |\n|---|--:|\n| Train | 90 |\n---\n# Both\n\n### Left\n\n- one\n\n### Right\n\n- two\n---\n# Plan\n\n1. [book](https://example.com/)\n2. go\n---\n# End";
  expect(await readBy(readSlides, presentation, { type: "slides", format: "pptx", content })).toEqual([
    { title: "Trip & more", layout: "Title slide", notes: "Say hello.", tables: [], places: [0, 1] },
    { title: "Cost", layout: "Title and table or picture", notes: "", tables: [[["Item", "Euros"], ["Train", "90"]]], places: [0, 12, 14] },
    { title: "Both", layout: "Two columns", notes: "", tables: [], places: [0, 1, 2, 12] },
    { title: "Plan", layout: "Title and content", notes: "", tables: [], places: [0, 1, 12] },
    { title: "End", layout: "Title only", notes: "", tables: [], places: [0, 12] },
  ]);
});
