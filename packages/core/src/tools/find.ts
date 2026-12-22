import { z } from "zod";
import { defineTool, switchedOff, type ToolContext, type ToolOutput } from "./tool.ts";

export type FindKind = "skills" | "tools" | "knowledge" | "memory";
export type FindSource = { kind: FindKind; describe: string; search: (query: string, context: ToolContext) => Promise<ToolOutput> };

/** One search tool over everything that is too large to keep in the prompt. It does not name the kinds that are `off`, but a conversation may have begun with one. */
export const findTool = (sources: readonly FindSource[], off: readonly FindSource[] = []) => defineTool({
  name: "find",
  description: `Search what is available here. ${sources.map((source) => `${source.kind}: ${source.describe}`).join(" ")}`,
  kinds: ["chat", "agent"],
  parameters: z.object({ kind: z.enum([...sources, ...off].map((source) => source.kind)).meta({ enum: sources.map((source) => source.kind) }), query: z.string().min(1).describe("A few descriptive words") }),
  run: async (args, context) => (await sources.find((source) => source.kind === args.kind)?.search(args.query, context)) ?? switchedOff,
});
