export const goal = {
  command: "Work until a condition holds", commandHint: "the condition, or \"clear\"", newHint: "the condition",
  line: (condition: string) => `Goal: ${condition}`, none: "No goal is set.", clear: "Clear", clearLabel: "Clear the goal",
  tooLong: "A goal has at most 20,000 characters.", archived: "An archived conversation takes no goal.", noCondition: "Write after /goal what must hold, then send it.", notSet: "The goal is not set. Send the message, then set the goal.",
} as const;
