import type { ContextUse } from "@newharness/protocol";

/** Each kind keeps its colour whatever else is there. The many small ones share a grey, and the names beside them tell them apart. */
export type Kind = "messages" | "mcp" | "tools" | "prompt" | "other" | "buffer" | "free";
export type Row = { name: string; kind: Kind; tokens: number; share: number };

const kinds: Record<string, Kind> = { Conversation: "messages", "Connector schemas": "mcp", "Tool definitions": "tools", "Base instructions": "prompt" };
const order: Kind[] = ["messages", "mcp", "tools", "prompt", "other"];

/** What fills the window, the coloured kinds first and the rest by size, then what is left of it. Without a known window nothing is left to show. */
export function contextRows({ parts, window, used, compactAt, automatic, assumed }: ContextUse): { filled: Row[]; left: { buffer: number; free: number } | null } {
  const row = (name: string, tokens: number): Row => ({ name, kind: kinds[name] ?? "other", tokens, share: window > 0 ? tokens / window : 0 });
  const filled = parts.filter((part) => part.tokens > 0).map((part) => row(part.name, part.tokens)).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.tokens - a.tokens);
  if (assumed || window <= 0) return { filled, left: null };
  const room = Math.max(0, window - used);
  const buffer = automatic ? Math.min(room, Math.max(0, window - compactAt)) : 0;
  return { filled, left: { buffer, free: room - buffer } };
}
