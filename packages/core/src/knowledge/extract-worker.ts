/** Runs in a process of its own with a memory limit, because these files come from anywhere. */
import { extractText } from "./extract.ts";
import type { FileInput, FileRead } from "./read-file.ts";

/** As much as the largest text file that can be sent. A small sheet can repeat a long text without end, and the server would have to hold it all. */
const mostCharacters = 100 * 1024 * 1024;

async function read({ bytes, name }: FileInput): Promise<FileRead> {
  try {
    const result = await extractText(bytes, name);
    return result.kind === "text" && result.text.length > mostCharacters ? { kind: "failed", reason: "The document is too large." } : result;
  } catch (error) { return { kind: "failed", reason: error instanceof Error ? error.message : String(error) }; }
}

process.on("message", (input) => { void read(input as FileInput).then((result) => process.send?.(result)); });
