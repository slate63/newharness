export const performance = {
  title: "Performance", empty: "Nothing has been measured in this conversation yet.", when: "When", what: "What", prompt: "Read", cached: "From cache", written: "Written", readTime: "Reading time", speed: "Speed",
  intro: "How much the model read and wrote, and how much of the reading the cache saved. A long reading time after a change means the model had to read everything again.",
  perSecond: (rate: string) => `${rate}/s`, seconds: (value: string) => `${value} s`,
} as const;
