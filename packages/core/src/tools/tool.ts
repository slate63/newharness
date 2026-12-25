import type { Conversation, PendingRequest } from "@newharness/protocol";
import type { ToolDefinition } from "@newharness/runtime";
import { z } from "zod";
import type { StoredConversation } from "../conversation/store.ts";
import type { UserSpace } from "../users/space.ts";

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

/** For what a conversation began with and is not on offer any more. It holds only the app's own words. */
export const switchedOff: ToolOutput = { ok: false, text: "This is switched off now.", summary: "switched off", detail: { builtIn: true } };

type WithoutIds<T> = T extends unknown ? Omit<T, "id" | "conversationId"> : never;
export type Ask = WithoutIds<PendingRequest>;
/** `absent`: nobody was there, and the app answered in place of the person. */
export type Answer = ({ kind: "question"; text: string } | { kind: "permission"; allow: boolean; always?: boolean | undefined; remember?: boolean | undefined; feedback?: string | undefined }
  | { kind: "form"; accept: boolean; values?: Record<string, string | number | boolean> | undefined } | { kind: "link"; accept: boolean }
  | { kind: "change"; allow: boolean; values?: Record<string, string> | undefined; feedback?: string | undefined } | { kind: "device"; here?: boolean | undefined; allow?: boolean | undefined; feedback?: string | undefined }) & { absent?: true };

/** Whether a computer asks its person something, and is not only waited for. */
export const isAsking = (request: Ask): boolean => request.kind === "device" && request.asking !== undefined;

/** What may stand for a person who is not there: a no, or words for a question. A yes never does, so then a person is asked. */
export function withoutPerson(request: Ask, said: Answer | undefined): Answer | undefined {
  // Waiting for a computer needs nobody, and where commands run is only ever the person's choice.
  if (!said || said.kind !== request.kind || said.kind === "device") return undefined;
  if (said.kind === "question") return { kind: "question", text: said.text, absent: true };
  if (said.kind === "permission" || said.kind === "change") return said.allow ? undefined : { kind: said.kind, allow: false, absent: true };
  return said.accept ? undefined : { kind: said.kind, accept: false, absent: true };
}

const nobodyAllows = "Nobody is there to allow this. Go on without it, and say in your last message what you left out.";
/** Tells the model that something was not allowed. `then` is what it hears when the person gave no reason. */
export function notAllowed(answer: Answer, refused: string, then = ""): string {
  if (answer.absent) return nobodyAllows;
  const feedback = "feedback" in answer ? answer.feedback : undefined;
  return `${refused}${feedback ? ` They said: ${feedback}` : then}`;
}
/** The one line for a text of `notAllowed`. */
export const notAllowedLine = (text: string): string => (text === nobodyAllows ? "nobody was there to allow it" : "not allowed by the user");

export type ToolContext = {
  userId: string;
  conversation: StoredConversation;
  callId: string;
  /** The person asked for this call, not the model. Set by the engine from the event that holds the call, never from its arguments. */
  startedBy?: "person";
  signal: AbortSignal;
  /** Tokens a result may take. */
  outputCap: number;
  /** Puts a decision to the user and waits. With a signal, the question can be taken back. */
  ask: (request: Ask, signal?: AbortSignal) => Promise<Answer>;
  /**
   * For a helper that waits for anything but its own question, such as one that another helper asked: it gives up its place meanwhile. Without this
   * the other could wait for that place, and neither would go on. Undefined where nobody else is kept waiting.
   */
  away?: (<T>(wait: () => Promise<T>) => Promise<T>) | undefined;
  /** Live output for the interface. */
  stream: (text: string) => void;
};

export type Tool = {
  name: string;
  description: string;
  /** Instead of `description`, when a conversation's beginning is built. */
  describe?: (conversation: StoredConversation) => string;
  kinds: Conversation["kind"][];
  parameters: z.ZodType;
  /** Instead of `parameters`, when a conversation's beginning is built for a person and their first message. The tool itself takes what `parameters` takes. */
  shown?: (space: UserSpace, conversation: StoredConversation, firstMessage: string) => z.ZodType;
  /** What a call may hold, when that is more than `parameters`, which makes the definition: arguments of older definitions. Calls are parsed with this. */
  accepts?: z.ZodType;
  run: (args: never, context: ToolContext) => Promise<ToolOutput>;
};

/** Ties a tool's argument type to its schema: to what it accepts, where that is more. */
export function defineTool<S extends z.ZodType, A extends z.ZodType = S>(tool: Omit<Tool, "parameters" | "accepts" | "run"> & { parameters: S; accepts?: A; run: (args: z.output<A>, context: ToolContext) => Promise<ToolOutput> }): Tool {
  return tool as unknown as Tool;
}

/** Without a conversation `description` counts, and without the person's space `parameters`. */
export function toolDefinition(tool: Tool, conversation?: StoredConversation, space?: UserSpace, firstMessage = ""): ToolDefinition {
  const shape = (conversation && space && tool.shown?.(space, conversation, firstMessage)) ?? tool.parameters;
  const { $schema: _schema, additionalProperties: _extra, ...parameters } = z.toJSONSchema(shape, { io: "input" }) as Record<string, unknown>;
  return { type: "function", function: { name: tool.name, description: (conversation && tool.describe?.(conversation)) ?? tool.description, parameters } };
}
