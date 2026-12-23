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
  edit: {
    done: "Done", doneHint: "Close the editor. What you wrote is saved.", label: (title: string) => `Text of ${title}`, sides: "What is shown", text: "Text", result: "Result",
    tooLong: "Too long to edit here. Download it instead.", earlier: "Make this the newest first.", chooseFirst: "First choose what happens to your unsaved text.",
    notSaved: (reason: string) => `Not saved: ${reason}`, offline: "Not saved: no connection. Your text stays here.",
    deleted: "This item was deleted. Copy your text if you need it.", tooMuch: "That is too much text at once. Put it in in smaller parts.",
    clash: (byModel: boolean, line: number) => (byModel ? `The assistant changed the same place. Both texts are kept; look at line ${line}.` : `This was changed in another window at the same place. Both texts are kept; look at line ${line}.`),
    goToLine: "Show the line",
    before: "You have unsaved text from before.", use: "Use it", discard: "Discard it",
    leftOffline: (title: string) => `Your last changes to “${title}” are not saved: no connection. They are saved when it is back, as long as this page stays open.`,
    leftRefused: (title: string, reason: string) => `Your last changes to “${title}” are not saved: ${reason}`,
    leftDeleted: (title: string) => `“${title}” was deleted before your last changes to it were saved.`, copyText: "Copy your text",
    leftSignedOut: "Text that is not saved yet is kept on this page. Sign in again to save it.",
    signOutTitle: "Sign out and lose text?", signOutText: (titles: string[]) => `This is not saved and is deleted when you sign out: ${titles.map((title) => `“${title}”`).join(", ")}.`,
  },
  download: {
    making: "Making the file",
    formats: { docx: "Word", pptx: "PowerPoint", xlsx: "Excel", csv: "CSV", md: "Markdown", pdf: "PDF", page: "Web page", png: "PNG", svg: "SVG", source: "Source" },
  },
  menu: {
    more: (title: string) => `More for ${title}`, rename: "Rename", renameTitle: "Rename this item", name: "Name", asText: "Edit as text", plain: "Plain text field", copyTo: "Copy to a chat", delete: "Delete",
    deleteTitle: "Delete this item?", deleteText: (title: string, versions: number) => (versions === 1 ? `Delete “${title}”? This cannot be undone.` : `Delete “${title}” and its ${versions} versions? This cannot be undone.`),
    copyHelp: "The copy holds the newest version. This one stays as it is.", copyWhere: "Where to", newChat: "A new chat", search: "Search your chats", noChat: "No chat has this in its title.", copyAction: "Copy",
    fromIncognito: "This chat is incognito. The copy stays in the other chat when you close this one.",
    present: "Present", presentHint: "Opens in a new tab. Go on with the arrow keys or a tap; N shows the notes.",
    copied: (chat: string) => `Copied to “${chat}”.`, copiedNew: "Copied to a new chat.",
  },
  sheet: { more: (shown: number, all: number) => `The first ${shown.toLocaleString("en-US")} of ${all.toLocaleString("en-US")} rows are shown. The download has all of them.` },
  slides: {
    slide: (number: number, count: number) => `Slide ${number} of ${count}`, number: (number: number, count: number) => `${number} / ${count}`, notes: "Notes", noNotes: "This slide has no notes.",
    none: "There are no slides in this item yet.", more: (shown: number, all: number) => `The first ${shown} of ${all.toLocaleString("en-US")} slides are shown.`,
  },
} as const;
