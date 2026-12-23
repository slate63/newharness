export const chats = {
  newChats: "New chats", ownModel: "Model for new chats", ownModelHelp: "Also for new agent work. You can still choose another each time. Jobs are not changed.", mainModel: "The server's main model",
  ownEffort: "Reasoning effort for new chats", ownEffortHelp: "Counts for models that can reason.", usualEffort: "Medium, as usual",
  /** An entry of a list: chosen earlier, and not to be had now. */
  away: (name: string) => `${name} (not available)`,
  awayInstead: (own: string, name: string, machine: string) => `Your model for new chats, ${own}, is not available. ${name} on ${machine} is used instead.`,
  awayAlone: (own: string) => `Your model for new chats, ${own}, is not available, and there is no other yet.`,
  answeredInstead: (name: string, asked: string) => `The model program answered with ${name} instead of ${asked}.`,
  /** `machine` is null when the model runs where the one before it does. */
  answersNext: (name: string, machine: string | null, tokens: string) => `From your next message, ${name}${machine === null ? "" : ` on ${machine}`} answers. It reads the chat again, about ${tokens} tokens.`,
  summarisesFirst: (now: string, next: string) => `${now} first writes a summary, because the chat is longer than ${next} can take.`,
  summarisesItself: (now: string, next: string) => `${now} cannot be reached, so ${next} summarises the part that fits.`,
  tooLongForNext: (next: string) => `This chat is longer than ${next} can take, and auto-compact is off. Compact it, or choose another model.`,
  lengthUnknown: (next: string) => `How much ${next} takes is not known yet.`,
  picturesNotShown: (count: number) => `${count === 1 ? "1 picture is" : `${count} pictures are`} not shown to it, because it cannot see.`,
  undoModel: "Undo", undoModelHint: (now: string) => `Keep ${now}`,
  given: "An earlier chat was given to the assistant", notGiven: "A linked chat could not be given to the assistant", named: "The assistant was told of the linked chat. It asks you before it reads it",
  outside: "The linked chat was not sent, because a model of this chat runs on a machine outside your network and cannot ask you first.",
  earlier: (when: string) => `Earlier chat, ${when}`,
  found: "Earlier chats that were found", from: "From earlier chats",
  lookThrough: "Look through earlier chats", lookThroughHelp: "Lets the assistant search your earlier chats when you refer to one. Chats of a project are found only inside that project. Incognito chats and chats with a private file are never searched. What was found stays in the chat that looked for it, also when you delete the chat it came from.",
  otherVersion: "This message is in another version of this chat.", showVersion: "Show it", messageGone: "That message is no longer there.",
  answeredAgain: (asked: string) => `The model program answered with ${asked} again.`,
} as const;
