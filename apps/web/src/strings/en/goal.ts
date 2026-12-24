export const goal = {
  command: "Work until a condition holds", commandHint: "the condition, or \"clear\"",
  line: (condition: string) => `Goal: ${condition}`, none: "No goal is set.", clear: "Clear", clearLabel: "Clear the goal",
  tooLong: "A goal has at most 2,000 characters.", agentOnly: "Goals are for agent work.", sayFirst: "Say what to do first, then set the goal.",
} as const;
