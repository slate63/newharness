/** What a computer of the person does and asks by itself. */
export const desktop = {
  asking: (computer: string) => `Asking on ${computer}`, since: (when: string) => `Waiting since: ${when}`, there: "Answer it there.",
  announce: (computer: string, title: string, canAnswer: boolean) => `Asking on ${computer}: ${title}${canAnswer ? "" : " Answer it there."}`,
  openApp: "Open the desktop app on this computer to work in its folders.", noFolders: "This version of the app cannot link folders yet.", choose: "Choose a folder.",
  onlyAgent: "Folders are for agent work.", linked: "The folder is linked. It appears here in a moment.", list: "Folders on this computer",
  reveal: { darwin: "Show in Finder", win32: "Show in Explorer", linux: "Show in the file manager" }, notRevealed: "This file could not be shown.",
  problems: {
    refused: "The app did not accept this.", "too-often": "That was too often. Wait a minute and try again.", "already-open": "The app is already asking you something. Look for its window.",
    "not-available": "This version of the app cannot do that yet.", failed: "The app could not do that.",
  },
} as const;
