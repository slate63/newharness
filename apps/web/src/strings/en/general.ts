export const general = {
  instructions: "Instructions for every conversation", instructionsHelp: "Given to the model at the start of each new conversation. Changing them makes open conversations read everything again once.",
  theme: "Appearance", themeHelp: "Applies as soon as you choose, and follows you to every device you sign in on.",
  themes: { system: "Same as this device", light: "White", dark: "Dark" }, deviceNow: (dark: boolean) => `${dark ? "Dark" : "White"} at the moment`, notifications: "Notifications", notificationsHelp: "Tells you when a reply is ready or something needs your decision while you are looking elsewhere.",
  limit: (used: number) => `${used} of 20,000 characters`,
  compaction: "Long conversations", automatic: "Auto-compact", automaticHelp: "When the window fills up, earlier messages are replaced by a summary for the model. You still see them all.",
  at: "Compact when the window is this full", atHelp: "Lower leaves more room for long replies. Higher keeps the exact words longer.", everywhere: "Holds for all your conversations. Jobs always compact.", percent: (value: number) => `${value}%`,
} as const;
