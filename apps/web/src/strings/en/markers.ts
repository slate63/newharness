export const markers = {
  compaction: "Earlier messages were compacted",
  compacted: (before: string, after: string, freed: string) => `Earlier messages were compacted: from ${before} to ${after} tokens, ${freed} freed`, compactionSummary: "Read the summary", instructions: "Instructions changed from here on",
  compactedFor: (said: string, name: string) => `${said}. ${name} answers from here on.`,
  model: (name: string) => `Answered by ${name} from here on`, preparedAgain: "Prepared again for the model that now answers", fallback: "Switched to simpler tool calls because this model struggled with the usual format", window: "The working window changed from here on", tools: "New abilities were switched on, so the model read the conversation again", vision: "The setting for pictures changed from here on",
  trim: (count: number) => (count === 1 ? "1 older tool result was shortened" : `${count} older tool results were shortened`),
} as const;
