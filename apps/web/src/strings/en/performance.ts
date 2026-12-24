export const performance = {
  title: "Performance", empty: "Nothing has been measured in this conversation yet.", when: "When", what: "What",
  read: "Tokens in", cached: "Of these from cache", written: "Tokens out", readTime: "Reading time", speed: "Speed", requests: "Requests to the model",
  waited: "Waiting for the model", first: "Until the first word", writing: "Writing", other: "Tools and waiting for you", total: "In all",
  intro: "What the model read and wrote, how long each request took, and how much of the reading the cache saved. A long time until the first word after a change means the model had to read everything again.",
  again: "Each request sends the conversation again, so its tokens count each time.",
  reply: "Statistics of this reply", replyHint: "Tokens and times of this reply", whole: "This conversation",
  in: (tokens: string) => `${tokens} in`, out: (tokens: string) => `${tokens} out`,
  perSecond: (rate: string) => `${rate} tokens/s`, seconds: (value: string) => `${value} s`,
} as const;
