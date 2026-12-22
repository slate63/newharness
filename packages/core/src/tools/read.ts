import { z } from "zod";
import type { Workspaces } from "../workspace/registry.ts";
import type { UserSpaces } from "../users/space.ts";
import { defineTool } from "./tool.ts";

export const readTool = (spaces: UserSpaces, workspaces: Workspaces) => defineTool({
  name: "read",
  description: "Read a text file, with line numbers. Relative paths start in /workspace. Long files come in parts.",
  kinds: ["chat", "agent"],
  parameters: z.object({
    path: z.string().min(1), start: z.number().int().min(1).optional().describe("First line, from 1"), count: z.number().int().min(1).optional().describe("How many lines"),
  }),
  run: async ({ path, start = 1, count }, { userId, conversation, outputCap }) => {
    const file = await workspaces.for(spaces.get(userId), conversation).readText(path);
    const lines = file.text.split("\n").slice(0, file.lines);
    if (file.lines === 0) return { text: `${file.path} is empty.`, summary: `read ${file.path}, empty` };
    if (start > file.lines) return { ok: false, text: `${file.path} has only ${file.lines} lines.`, summary: "past the end" };
    // Filled to just under the cap, so the result is never cut in the middle.
    let room = Math.floor(outputCap / 0.29) - 300;
    const shown: string[] = [];
    for (const [index, line] of lines.slice(start - 1, count === undefined ? undefined : start - 1 + count).entries()) {
      const text = `${start + index}\t${line.length > 2000 ? `${line.slice(0, 2000)}… [line cut, ${line.length} characters]` : line}`;
      room -= text.length + 1;
      if (room < 0 && shown.length) break;
      shown.push(text);
    }
    const end = start + shown.length - 1;
    const more = end < file.lines ? `\n[Lines ${start} to ${end} of ${file.lines}. Continue with start: ${end + 1}.]` : "";
    return { text: shown.join("\n") + more, summary: `read ${file.path}, lines ${start} to ${end} of ${file.lines}`, detail: { path: file.path } };
  },
});
