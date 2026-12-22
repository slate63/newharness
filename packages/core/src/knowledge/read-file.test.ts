import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "./read-file.ts";

const office = (parts: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])));

/** One page in Helvetica, Symbol and ZapfDingbats, none of which is in the file, so the library's own tables of characters are needed. */
function pdf(content: string): Buffer {
  const font = (name: string, more = "") => `<< /Type /Font /Subtype /Type1 /BaseFont /${name}${more} >>`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, font("Helvetica", " /Encoding /WinAnsiEncoding"), font("Symbol"), font("ZapfDingbats"),
  ];
  let file = "%PDF-1.7\n";
  const places = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return `${String(at).padStart(10, "0")} 00000 n \n`; });
  return Buffer.from(`${file}xref\n0 8\n0000000000 65535 f \n${places.join("")}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF`, "latin1");
}

const failed = (reason: string) => ({ kind: "failed", reason });
/** Only what became of it, because a test that fails would otherwise compare megabytes. */
const outcome = async (bytes: Uint8Array, name: string) => { const read = await readFile(bytes, name); return read.kind === "failed" ? read.reason : read.kind; };

describe("the text of a file", () => {
  it("is read from a PDF, also when its fonts are not in it", async () => {
    const page = "BT /F1 12 Tf 50 700 Td (The harbour ferry got its bell in 1911.) Tj 0 -20 Td (Caf\\351 costs 5 crowns.) Tj /F2 12 Tf 0 -20 Td (abc) Tj /F3 12 Tf 0 -20 Td (abc) Tj ET";
    expect(await readFile(pdf(page), "ferry.pdf")).toEqual({ kind: "text", pages: 1, text: "## Page 1\nThe harbour ferry got its bell in 1911.\nCafé costs 5 crowns.\nαβχ\nabc" });
  });

  it("is read from a Word file with its headings and tables", async () => {
    const document = `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Costs &amp; times</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Bell</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>212 Kč</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    expect(await readFile(office({ "word/document.xml": document }), "Costs.DOCX")).toEqual({ kind: "text", text: "## Costs & times\nBell\n | 212 Kč\n |" });
  });

  it("is read from every sheet", async () => {
    const parts = {
      "xl/workbook.xml": `<sheets><sheet name="May"/><sheet name="June"/></sheets>`, "xl/sharedStrings.xml": "<sst><si><t>Rent</t></si></sst>",
      "xl/worksheets/sheet1.xml": `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>950</v></c></row>`, "xl/worksheets/sheet2.xml": `<row r="1"><c r="A1"><v>7</v></c></row>`,
    };
    expect(await readFile(office(parts), "book.xlsx")).toEqual({ kind: "text", text: "## May\nRent |  | 950\n\n## June\n7" });
  });

  it("is read from slides with their notes", async () => {
    const parts = { "ppt/slides/slide1.xml": "<a:p><a:r><a:t>Hello</a:t></a:r></a:p>", "ppt/slides/slide2.xml": "<a:p><a:r><a:t>Bye</a:t></a:r></a:p>", "ppt/notesSlides/notesSlide2.xml": "<a:p><a:r><a:t>Wave</a:t></a:r></a:p>" };
    expect(await readFile(office(parts), "deck.pptx")).toEqual({ kind: "text", text: "## Slide 1\nHello\n\n## Slide 2\nBye\nNotes: Wave" });
  });

  it("is kept as it is in a text file, also in one as large as may be sent", async () => {
    expect(await readFile(Buffer.from("\ufeffGrüße 😀\r\n"), "a.txt")).toEqual({ kind: "text", text: "Grüße 😀\r\n" });
    const read = await readFile(Buffer.alloc(100 * 1024 * 1024, "many words here\n"), "log.txt");
    expect(read.kind === "text" && read.text.length).toBe(100 * 1024 * 1024);
  });

  it("is not looked for in pictures and unknown files", async () => {
    expect(await readFile(Buffer.from("x"), "a.png")).toEqual({ kind: "image" });
    expect(await readFile(Buffer.from([1, 0, 2]), "a.bin")).toEqual({ kind: "unknown" });
    expect(await readFile(pdf(""), "scan.pdf")).toEqual({ kind: "scan", pages: 1 });
  });
});

describe("a file that cannot be read", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("says why", async () => {
    expect(await readFile(Buffer.from("no archive"), "a.docx")).toEqual(failed("invalid zip data"));
    expect(await readFile(Buffer.from("no document"), "a.pdf")).toEqual(failed("Invalid PDF structure."));
    expect(await readFile(office({ "word/document.xml": " ".repeat(60_000_001) }), "a.docx")).toEqual(failed("The document is too large."));
  });

  // In a thread, this file of 140 kB ended the whole server and not only the thread.
  it("ends nothing but its own reading when it fills the memory", async () => {
    const wide = `<row><c r="SF1"/></row>`.repeat(250_000);
    const book = office(Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`xl/worksheets/sheet${index + 1}.xml`, wide])));
    expect(book.length).toBeLessThan(1_000_000);
    const late: number[] = [];
    let due = performance.now() + 100;
    const timer = setInterval(() => { const now = performance.now(); late.push(now - due); due = now + 100; }, 100);
    const result = await outcome(book, "book.xlsx");
    clearInterval(timer);
    expect(result).toBe("It could not be read.");
    expect(late.length).toBeGreaterThan(5);
    // Another program may hold the computer up once. Reading the file here would hold up every one of them.
    expect(late.filter((ms) => ms <= 50).length).toBeGreaterThanOrEqual(late.length - 3);
    expect(await outcome(Buffer.from("still here"), "a.txt")).toBe("text");
  }, 60_000);

  it("does not hand on far more text than a file can hold", async () => {
    const cells = Array.from({ length: 26 }, (_, index) => `<c r="${String.fromCharCode(65 + index)}1" t="s"><v>0</v></c>`).join("");
    const book = office({ "xl/sharedStrings.xml": `<si><t>${"x".repeat(5_000_000)}</t></si>`, "xl/worksheets/sheet1.xml": `<row>${cells}</row>` });
    expect(await outcome(book, "book.xlsx")).toBe("The document is too large.");
  });

  it("is given up after a minute", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Each of these beginnings is searched for its end up to the end of the file.
    const slow = outcome(office({ "ppt/slides/slide1.xml": "<a:p>".repeat(2_000_000) }), "deck.pptx");
    let done = false;
    void slow.then(() => { done = true; });
    vi.advanceTimersByTime(59_000);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(done).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(await slow).toBe("It took too long to read.");
    expect(await outcome(Buffer.from("still here"), "a.txt")).toBe("text");
  });
});

it("reads all of several files that come at once", async () => {
  const read = await Promise.all([1, 2, 3, 4, 5].map((number) => readFile(Buffer.from(`file ${number}`), `${number}.txt`)));
  expect(read.map((file) => file.kind === "text" && file.text)).toEqual(["file 1", "file 2", "file 3", "file 4", "file 5"]);
});
