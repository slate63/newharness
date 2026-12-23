/** Stands in for the process that makes files. The title says what it does. */
import type { ExportAnswer, ExportInput } from "../../packages/core/src/items/export/run-export.ts";

process.on("message", (input) => {
  const { title, content } = input as ExportInput;
  if (title === "ends") process.exit(1);
  if (title === "never") return;
  const lost = Array.from({ length: title === "loses" ? 25 : 0 }, (_, index) => `Slide ${index + 1} is too full.`);
  const answer: ExportAnswer = title === "fails" ? { failed: "no such thing" } : title === "large" ? { tooLarge: true } : { made: { name: "a.md", mediaType: "text/markdown", bytes: Buffer.from(content), lost } };
  process.send?.(answer);
});
