export const menu = {
  label: "Menu", open: "Open the menu", close: "Close the menu", newChat: "New chat", search: "Search conversations", conversations: "Conversations",
  pinned: "Pinned", today: "Today", earlier: "Earlier", incognito: "Incognito", archived: "Archived", showArchived: "Show archived", hideArchived: "Hide archived",
  empty: "No conversations yet.", noArchived: "Nothing is archived.", noHits: "Nothing matches. Try fewer or different words.", hits: (count: number) => (count === 1 ? "1 result" : `${count} results`),
  skills: "Skills", settings: "Settings", signOut: "Sign out", settingsFor: (name: string, waiting: number) => `Settings, signed in as ${name}${waiting === 0 ? "" : waiting === 1 ? ", 1 thing is waiting for you" : `, ${waiting} things are waiting for you`}`, untitled: "New conversation",
  more: (title: string) => `More for ${title}`, rename: "Rename", pin: "Pin", unpin: "Unpin", archive: "Archive", unarchive: "Take out of the archive", delete: "Delete",
  exportMarkdown: "Export as Markdown", exportJson: "Export as JSON", renameTitle: "Rename conversation", renameLabel: "Title",
  deleteTitle: "Delete this conversation?", deleteText: (title: string) => `"${title}" and its files are deleted from the server. This cannot be undone.`,
  closeIncognito: "Close and forget", closeIncognitoTitle: "Close this incognito chat?", closeIncognitoText: "It is wiped from the server. This cannot be undone.",
  activity: { idle: "", queued: "Waiting for the model", running: "Working", waiting: "Waiting for you" },
} as const;
