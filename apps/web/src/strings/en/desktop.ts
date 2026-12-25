/** What a computer of the person does and asks by itself. */
export const desktop = {
  asking: (computer: string) => `Asking on ${computer}`, since: (when: string) => `Waiting since: ${when}`, there: "Answer it there.",
  announce: (computer: string, title: string, canAnswer: boolean) => `Asking on ${computer}: ${title}${canAnswer ? "" : " Answer it there."}`,
  openApp: "Open the desktop app on this computer to work in its folders.", noFolders: "This version of the app cannot link folders yet.", choose: "Choose a folder.",
  onlyAgent: "Folders are for agent work.", linked: "The folder is linked. It appears here in a moment.", list: "Folders on this computer",
  reveal: { darwin: "Show in Finder", win32: "Show in Explorer", linux: "Show in the file manager" }, notRevealed: "This file could not be shown.",
  opened: {
    files: "What you opened is in this new chat. Nothing is sent until you send it.", signIn: "Sign in to go on with what you opened.",
    fromLink: "This text came from a link. Read it first. Only the Send button sends it.", waiting: "This text came from a link.", add: "Add to my message", drop: "Discard", show: "Show",
    text: "A link brought a text for a new chat.", chat: "A link leads to a chat.",
    notes: {
      folder: "A folder cannot be attached. Choose a folder under Folders.", "not-a-file": "This is not a file itself, but a link or something else. Open the file it stands for.",
      "too-large": "That is too large to open with the app: at most 100 MB together. Drop the files on this page instead.", "too-many": "At most 20 files can be opened at once. The others were left out.",
      changed: "This file changed while it was read. Open it again.", unreadable: "This file could not be read.", late: "What you opened waited too long. Open it again.",
      connected: "This computer is connected already. A link cannot change that.", "not-available": "A link wants to connect this computer. This version of the app cannot do that yet.",
    },
  },
  problems: {
    refused: "The app did not accept this.", "too-often": "That was too often. Wait a minute and try again.", "already-open": "The app is already asking you something. Look for its window.",
    "not-available": "This version of the app cannot do that yet.", failed: "The app could not do that.",
  },
} as const;
