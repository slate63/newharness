export const chats = {
  newChats: "New chats", ownModel: "Model for new chats", ownModelHelp: "Also for new agent work. You can still choose another each time. Jobs are not changed.", mainModel: "The server's main model",
  ownEffort: "Reasoning effort for new chats", ownEffortHelp: "Counts for models that can reason.", usualEffort: "Medium, as usual",
  /** An entry of a list: chosen earlier, and not to be had now. */
  away: (name: string) => `${name} (not available)`,
  awayInstead: (own: string, name: string, machine: string) => `Your model for new chats, ${own}, is not available. ${name} on ${machine} is used instead.`,
  awayAlone: (own: string) => `Your model for new chats, ${own}, is not available, and there is no other yet.`,
  answeredInstead: (name: string, asked: string) => `The model program answered with ${name} instead of ${asked}.`,
  answeredAgain: (asked: string) => `The model program answered with ${asked} again.`,
} as const;
