import type { Conversation, PendingRequest } from "@newharness/protocol";
import type { ToolDefinition } from "@newharness/runtime";
import { z } from "zod";
import type { StoredConversation } from "../conversation/store.ts";

export type ToolOutput = {
  text: string;
  /** One line kept when the result is later collapsed. */
  summary: string;
  ok?: boolean;
  /** Returned whole, whatever its size. */
  uncapped?: boolean;
  /** Never collapsed by trim. */
  keep?: boolean;
  /** For the interface only. */
  detail?: unknown;
};

type WithoutIds<T> = T extends unknown ? Omit<T, "id" | "conversationId"> : never;
export type Ask = WithoutIds<PendingRequest>;
export type Answer = { kind: "question"; text: string } | { kind: "permission"; allow: boolean; always?: boolean | undefined; feedback?: string | undefined }
  | { kind: "form"; accept: boolean; values?: Record<string, string | number | boolean> | undefined } | { kind: "link"; accept: boolean }
  | { kind: "change"; allow: boolean; values?: Record<string, string> | undefined; feedback?: string | undefined };

export type ToolContext = {
  userId: string;
  conversation: StoredConversation;
  callId: string;
  signal: AbortSignal;
  /** Tokens a result may take. */
  outputCap: number;
  /** Puts a decision to the user and waits. With a signal, the question can be taken back. */
  ask: (request: Ask, signal?: AbortSignal) => Promise<Answer>;
  /** Live output for the interface. */
  stream: (text: string) => void;
};

export type Tool = {
  name: string;
  description: string;
  kinds: Conversation["kind"][];
  parameters: z.ZodType;
  run: (args: never, context: ToolContext) => Promise<ToolOutput>;
};

/** Ties a tool's argument type to its schema. */
export function defineTool<S extends z.ZodType>(tool: Omit<Tool, "parameters" | "run"> & { parameters: S; run: (args: z.output<S>, context: ToolContext) => Promise<ToolOutput> }): Tool {
  return tool as unknown as Tool;
}

export function toolDefinition(tool: Tool): ToolDefinition {
  const { $schema: _schema, additionalProperties: _extra, ...parameters } = z.toJSONSchema(tool.parameters, { io: "input" }) as Record<string, unknown>;
  return { type: "function", function: { name: tool.name, description: tool.description, parameters } };
}
