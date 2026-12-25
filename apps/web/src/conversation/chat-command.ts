/** Commands about the conversation itself. A skill or a connector's prompt of the same name goes before them. */
export const chatCommands = ["compact", "context", "goal", "review"] as const;
export type ChatCommand = { name: (typeof chatCommands)[number]; rest: string };

export function chatCommand(text: string, taken: readonly string[]): ChatCommand | null {
  const match = /^\s*\/(compact|context|goal|review)(?:\s+([\s\S]*))?$/.exec(text);
  const name = match?.[1] as ChatCommand["name"] | undefined;
  return name && !taken.includes(name) ? { name, rest: match?.[2]?.trim() ?? "" } : null;
}
