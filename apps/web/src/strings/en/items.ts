export const items = {
  /** Asked when a chat is deleted, or a project with its chats. */
  keepInLibrary: (count: number) => (count === 1 ? "Keep the item made here in the library" : `Keep the ${count} items made here in the library`),
  /** One line in the history for what the assistant was told of the side panel. */
  told: {
    changed: (title: string) => `The assistant was told that you changed “${title}”.`, added: (title: string) => `The assistant was told that you added “${title}”.`,
    deleted: (title: string) => `The assistant was told that you deleted “${title}”.`, branch: (title: string) => `The assistant was told that “${title}” was changed on another branch.`,
  },
  editor: {
    leave: "To leave the text with the keyboard, press Escape and then Tab.",
    /** By the words the editor's library asks for. A $ stands for a number. */
    phrases: {
      Find: "Find", Replace: "Replace with", next: "Next", previous: "Previous", all: "Mark all", "match case": "Same capitals", regexp: "Regular expression", "by word": "Whole words",
      replace: "Replace", "replace all": "Replace all", close: "Close", "current match": "Found", "on line": "on line", "replaced match on line $": "Replaced on line $", "replaced $ matches": "Replaced $ times",
      "Go to line": "Go to line", go: "Go", "Control character": "Control character", "Selection deleted": "The marked text was deleted",
    },
  },
} as const;
