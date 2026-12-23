import { z } from "zod";
import { defineTool, switchedOff, type ToolContext, type ToolOutput } from "./tool.ts";

export type FindKind = "skills" | "tools" | "knowledge" | "memory" | "conversations" | "web";
export type FindSource = {
  kind: FindKind; describe: string;
  /** Describes the argument `in`, for a kind that can search within one thing. */
  within?: string;
  search: (query: string, context: ToolContext, within?: string) => Promise<ToolOutput>;
};

/** One search tool over everything that is too large to keep in the prompt. It does not name the kinds that are `off`, but a conversation may have begun with one. */
export const findTool = (sources: readonly FindSource[], off: readonly FindSource[] = []) => {
  const query = z.string().min(1), place = sources.find((source) => source.within)?.within;
  const kinds = (from: readonly FindSource[]) => z.enum(from.map((source) => source.kind));
  return defineTool({
    name: "find",
    description: `Search what is available here. ${sources.map((source) => `${source.kind}: ${source.describe}`).join(" ")}`,
    kinds: ["chat", "agent"],
    parameters: z.object({ kind: kinds(sources), query: query.describe("A few descriptive words"), ...(place ? { in: z.string().optional().describe(place) } : {}) }),
    accepts: z.object({ kind: kinds([...sources, ...off]), query, in: z.string().optional() }),
    run: async (args, context) => {
      const source = sources.find(({ kind }) => kind === args.kind);
      if (!source) return switchedOff;
      if (args.in && !source.within) return { ok: false, text: "in is only for the kind web.", summary: "invalid call", detail: { builtIn: true } };
      return source.search(args.query, context, args.in || undefined);
    },
  });
};
