/** Runs in a process of its own with a memory limit, because a model or a stranger may have written the text. */
import { type ExportAnswer, type ExportInput, largestExport } from "./run-export.ts";
import { writers } from "./writers.ts";

async function write(input: ExportInput): Promise<ExportAnswer> {
  try {
    const writer = await writers[input.format]?.();
    if (!writer) return { failed: "There is no writer for this format." };
    const made = await writer(input);
    return made.bytes.length > largestExport ? { tooLarge: true } : { made };
  } catch (error) { return { failed: error instanceof Error ? (error.stack ?? error.message) : String(error) }; }
}

process.on("message", (input) => { void write(input as ExportInput).then((answer) => process.send?.(answer)); });
