import { join } from "node:path";
import { apart } from "../apart.ts";
import type { Extracted } from "./extract.ts";

export type FileInput = { bytes: Uint8Array; name: string };
export type FileRead = Extracted | { kind: "failed"; reason: string };

const read = apart<FileInput, FileRead>(join(import.meta.dirname, "extract-worker.ts"), { megabytes: 512, longestMs: 60_000 });

/** Reads a file's text. These files come from anywhere, so that is done apart from the server. */
export async function readFile(bytes: Uint8Array, name: string): Promise<FileRead> {
  const outcome = await read({ bytes, name });
  return outcome.ended === "answered" ? outcome.result : { kind: "failed", reason: outcome.ended === "late" ? "It took too long to read." : "It could not be read." };
}
