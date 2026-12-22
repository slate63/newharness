import { z } from "zod";
import { defineTool, type ToolContext, type ToolOutput } from "./tool.ts";

export type FindKind = "skills" | "tools" | "knowledge" | "memory";
export type FindSource = { kind: FindKind; describe: string; search: (query: string, context: ToolContext) => Promise<ToolOutput> };

/** One search tool over everything that is too large to keep in the prompt. */
export const findTool = (sources: readonly FindSource[]) => defineTool({
  name: "find",
  description: `Search what is available here. ${sources.map((source) => `${source.kind}: ${source.describe}`).join(" ")}`,
  kinds: ["chat", "agent"],
  parameters: z.object({ kind: z.enum(sources.map((source) => source.kind) as [FindKind, ...FindKind[]]), query: z.string().min(1).describe("A few descriptive words") }),
  run: (args, context) => (sources.find((source) => source.kind === args.kind) as FindSource).search(args.query, context),
});
