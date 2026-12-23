import { join } from "node:path";
import { type ExportFormat, exportsOf, type PanelType } from "@newharness/protocol";
import { apart, atOnce } from "../../apart.ts";
import { UserError } from "../../errors.ts";

/** `pictures`: its diagrams as PNG, in the order of `blocksOf`, for slides those of each slide without its notes, empty for one that could not be drawn. `today` is the day where the person is, for formulas. */
export type ExportInput = { type: PanelType; title: string; language: string; content: string; format: ExportFormat; paper: "a4" | "letter"; pictures: Uint8Array[]; today: string };
/** `lost` says in whole sentences what is not in the file as it is on the screen. */
export type Exported = { name: string; mediaType: string; bytes: Uint8Array; lost: string[] };
/** One for each format. It runs in a process that can read files and nothing else. */
export type Writer = (input: ExportInput) => Promise<Exported>;
/** What the process answers. `failed` is for the log. */
export type ExportAnswer = { made: Exported } | { tooLarge: true } | { failed: string };

export const largestExport = 50 * 1024 * 1024;
const mostWaiting = 10;
const mostLost = 20;

export const busyConverting = (): UserError => new UserError("unavailable", "The server is converting other documents. Try again in a minute.");
/** What always works: Markdown for what is written in it, and otherwise the text as it is. */
const instead = ({ type, format }: ExportInput): string => (format !== "md" && exportsOf[type].includes("md") ? "Try Markdown." : "Download its source instead.");
const shortened = (lost: string[]): string[] => (lost.length > mostLost ? [...lost.slice(0, mostLost - 1), `${lost.length - mostLost + 1} more things are not as they were.`] : lost);

/** `log` gets the reason when it fails; the person gets a sentence that says what to do. */
export function exporter(worker: string, limits: { megabytes: number; longestMs: number }): (input: ExportInput, log: (line: string) => void) => Promise<Exported> {
  const convert = apart<ExportInput, ExportAnswer>(worker, limits);
  let begun = 0;
  return async (input, log) => {
    if (begun >= atOnce + mostWaiting) throw busyConverting();
    begun++;
    try {
      const outcome = await convert(input);
      if (outcome.ended === "late") throw new UserError("unavailable", `This took too long to convert. ${instead(input)}`);
      const answer: ExportAnswer = outcome.ended === "answered" ? outcome.result : { failed: "The process ended without an answer." };
      if ("tooLarge" in answer) throw new UserError("invalid", `The file would be larger than 50 MB. ${instead(input)}`);
      if ("failed" in answer) {
        log(`export of an item as ${input.format}: ${answer.failed}`);
        throw new UserError("unavailable", `This could not be converted. ${instead(input)}`);
      }
      return { ...answer.made, lost: shortened(answer.made.lost) };
    } finally { begun--; }
  };
}

export const runExport = exporter(join(import.meta.dirname, "export-worker.ts"), { megabytes: 512, longestMs: 60_000 });
