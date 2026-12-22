import type { ChatMessage, ToolDefinition } from "@newharness/runtime";

const ratios = new Map<string, number>();
const defaultRatio = 0.29;

export function characters(messages: readonly ChatMessage[], tools: readonly ToolDefinition[] = []): number {
  let total = tools.length ? JSON.stringify(tools).length : 0;
  for (const message of messages) {
    total += 12;
    if (typeof message.content === "string") total += message.content.length;
    else for (const part of message.content) total += part.type === "text" ? part.text.length : 3500;
    if (message.role === "assistant") total += (message.reasoning_content?.length ?? 0) + (message.tool_calls ? JSON.stringify(message.tool_calls).length : 0);
  }
  return total;
}

/** Whether any message holds a picture. What a picture costs differs from model to model, and its characters are only a guess. */
export function holdsPicture(messages: readonly ChatMessage[]): boolean {
  return messages.some(({ content }) => typeof content !== "string" && content.some((part) => part.type === "image_url"));
}

/** Learns each model's tokens per character from what its backend reports, so no tokenizer is needed. */
export function learnRatio(model: string, chars: number, tokens: number): void {
  if (chars < 2000 || tokens <= 0) return;
  ratios.set(model, Math.min(1, Math.max(0.15, tokens / chars)));
}
export function tokensFor(chars: number, model?: string): number { return Math.ceil(chars * ((model && ratios.get(model)) || defaultRatio)); }
export const estimateTokens = (text: string, model?: string): number => tokensFor(text.length, model);

/** Keeps the head and tail of a long result; the caller has the full text on disk. */
export function capText(text: string, maxTokens: number, pointer: string): { text: string; cut: boolean } {
  return capCharacters(text, Math.floor(maxTokens / defaultRatio), pointer);
}
export function capCharacters(text: string, maxChars: number, pointer: string): { text: string; cut: boolean } {
  if (text.length <= maxChars) return { text, cut: false };
  const tail = Math.floor(maxChars * 0.3);
  const head = maxChars - tail;
  return { cut: true, text: `${text.slice(0, head)}\n\n[… ${text.length - maxChars} characters left out. ${pointer} …]\n\n${text.slice(-tail)}` };
}
