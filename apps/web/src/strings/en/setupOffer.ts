export const setupOffer = {
  title: "Finish setting up", help: "The assistant goes through it with you, one step at a time, and asks before it changes anything.", left: (count: number) => (count === 1 ? "1 step is left." : `${count} steps are left.`),
  action: "Set up with the assistant", starting: "Starting", message: "Help me set up NewHarness.", dismiss: "Hide this",
  dismissedStart: "Hidden here. You can still start it in Settings, under General.", dismissedSettings: "Hidden. You can still start it by typing /set-up-newharness in a chat.",
} as const;
