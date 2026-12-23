import { fileName } from "./file-name.ts";
import type { Writer } from "./run-export.ts";

export const markdown: Writer = async ({ title, content }) => ({ name: fileName(title, "md"), mediaType: "text/markdown; charset=utf-8", bytes: Buffer.from(content), lost: [] });
