import type { ToolDefinition } from "@newharness/runtime";
import type { RenderedMessage } from "./render.ts";
import { capCharacters, characters, messageTokens, tokensFor } from "./tokens.ts";

const lost: RenderedMessage = { role: "user", content: "(The oldest messages could not be read.)" };
/** What one tool result may take of the room, once there is too little. */
const resultShare = 0.02;

/**
 * The history with the request for a summary at its end, in at most `room` tokens. While it fits it goes out unchanged,
 * so the backend's cache holds. Otherwise long results are shortened first, then the oldest messages left out.
 */
export function summaryMessages(history: readonly RenderedMessage[], request: string, tools: readonly ToolDefinition[], model: string, room: number): { messages: RenderedMessage[]; tokens: number; cut: boolean } {
  const tokens = (messages: readonly RenderedMessage[]) => messageTokens(messages, tools, model);
  const ask = (messages: readonly RenderedMessage[]): RenderedMessage[] => {
    const last = messages.at(-1);
    if (last?.role !== "user") return [...messages, { role: "user", content: request }];
    // One message, also behind pictures, because some chat templates insist on turns.
    return [...messages.slice(0, -1), { ...last, content: typeof last.content === "string" ? `${last.content}\n\n${request}` : [...last.content, { type: "text", text: request }] }];
  };
  let messages = ask(history);
  if (tokens(messages) <= room) return { messages, tokens: tokens(messages), cut: false };

  // Characters from here on, because that is what can be cut.
  const allowed = Math.floor(room / (tokensFor(1_000_000, model) / 1_000_000));
  const short = (message: RenderedMessage, most: number): RenderedMessage => (typeof message.content === "string" ? { ...message, content: capCharacters(message.content, most, "").text } as RenderedMessage : message);
  const start = history.slice(0, 1);
  const rest = history.slice(1).map((message) => (message.role === "tool" ? short(message, Math.max(400, Math.floor(allowed * resultShare))) : message));
  let dropped = false;
  const build = () => ask([...start, ...(dropped && rest[0]?.role !== "user" ? [lost] : []), ...rest]);
  messages = build();
  while (rest.length > 1 && tokens(messages) > room) {
    rest.shift();
    dropped = true;
    // A result without the call it answers would be refused.
    while (rest[0]?.role === "tool") rest.shift();
    messages = build();
  }
  // One message can be too long by itself.
  const over = characters(messages, tools) - allowed;
  const only = rest[0];
  if (over > 0 && rest.length === 1 && typeof only?.content === "string") { rest[0] = short(only, Math.max(400, only.content.length - over)); messages = build(); }
  return { messages, tokens: tokens(messages), cut: true };
}
