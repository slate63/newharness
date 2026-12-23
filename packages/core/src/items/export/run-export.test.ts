import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { packContainer } from "./container.ts";
import { exporter, type ExportInput, runExport } from "./run-export.ts";

const logged: string[] = [];
const log = (line: string) => { logged.push(line); };
const pretended = exporter(join(import.meta.dirname, "../../../../../tests/fixtures/export-worker.ts"), { megabytes: 128, longestMs: 60_000 });
const input = (title: string, change: Partial<ExportInput> = {}): ExportInput => ({ type: "markdown", title, language: "", content: "# Plän\n", format: "md", paper: "a4", pictures: [], today: "2026-12-23", ...change });
const make = (title: string, change?: Partial<ExportInput>) => pretended(input(title, change), log);
afterEach(() => { vi.useRealTimers(); logged.length = 0; });

describe("making a file of an item", () => {
  it("gives a document as Markdown under its title", async () => {
    const { bytes, ...file } = await runExport(input("Plán: März/April"), log);
    expect(file).toEqual({ name: "Plán MärzApril.md", mediaType: "text/markdown; charset=utf-8", lost: [] });
    expect(Buffer.from(bytes).toString()).toBe("# Plän\n");
    expect((await runExport(input("notes.md", { type: "slides" }), log)).name).toBe("notes.md");
  });

  it("logs why a format failed and tells the person what else to take", async () => {
    await expect(make("fails", { format: "xlsx" })).rejects.toMatchObject({ code: "unavailable", message: "This could not be converted. Try Markdown." });
    expect(logged).toEqual([expect.stringContaining("xlsx")]);
    await expect(make("ends", { type: "sheet", format: "xlsx" })).rejects.toThrow("This could not be converted. Download its source instead.");
    await expect(make("fails")).rejects.toThrow("This could not be converted. Download its source instead.");
    expect(logged.at(-1)).toContain("no such thing");
  });

  it("refuses a file that is too large", async () => {
    await expect(make("large", { format: "docx" })).rejects.toMatchObject({ code: "invalid", message: "The file would be larger than 50 MB. Try Markdown." });
    await expect(runExport(input("Plan", { content: "x".repeat(50 * 1024 * 1024 + 1) }), log)).rejects.toThrow("The file would be larger than 50 MB.");
  });

  it("ends one that takes too long, and the next one works", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const endless = make("never", { format: "docx" });
    const refused = expect(endless).rejects.toMatchObject({ code: "unavailable", message: "This took too long to convert. Try Markdown." });
    vi.advanceTimersByTime(60_000);
    await refused;
    expect((await make("fine")).name).toBe("a.md");
  });

  it("lets two go on and ten wait, refuses the eleventh, and has room again afterwards", async () => {
    const twelve = Array.from({ length: 12 }, () => make("fine"));
    await expect(make("fine")).rejects.toMatchObject({ code: "unavailable", message: "The server is converting other documents. Try again in a minute." });
    expect(await Promise.all(twelve)).toHaveLength(12);
    expect((await make("fine")).name).toBe("a.md");
  });

  it("names at most twenty things that are missing in the file, and how many more there are", async () => {
    const { lost } = await make("loses");
    expect(lost).toHaveLength(20);
    expect(lost.slice(18)).toEqual(["Slide 19 is too full.", "6 more things are not as they were."]);
  });
});

it("packs parts into one file, in their order and byte for byte", async () => {
  const picture = Uint8Array.from({ length: 70_000 }, (_, index) => (index * 7) % 256);
  const packed = await packContainer([{ name: "[Content_Types].xml", bytes: Buffer.from("<Types/>") }, { name: "ppt/media/image1.png", bytes: picture }, { name: "empty", bytes: new Uint8Array(0) }]);
  const parts = unzipSync(packed);
  expect(Object.keys(parts)).toEqual(["[Content_Types].xml", "ppt/media/image1.png", "empty"]);
  expect(Buffer.from(parts["ppt/media/image1.png"] as Uint8Array).equals(picture)).toBe(true);
});
