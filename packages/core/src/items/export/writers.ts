import type { ExportFormat } from "@newharness/protocol";
import type { Writer } from "./run-export.ts";

/** One line for each format that can be made. What stands here is offered in the interface and to API keys. Each is loaded only in the process that uses it. */
export const writers: Partial<Record<ExportFormat, () => Promise<Writer>>> = {
  docx: async () => (await import("./word.ts")).word,
  pptx: async () => (await import("./presentation.ts")).presentation,
  md: async () => (await import("./markdown.ts")).markdown,
  xlsx: async () => (await import("./workbook.ts")).workbook,
  csv: async () => (await import("./csv.ts")).csv,
};
export const madeFormats = Object.keys(writers) as ExportFormat[];
