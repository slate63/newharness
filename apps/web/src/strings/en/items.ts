export const items = {
  /** Asked when a chat is deleted, or a project with its chats. */
  keepInLibrary: (count: number) => (count === 1 ? "Keep the item made here in the library" : `Keep the ${count} items made here in the library`),
  library: {
    title: "Library", newDocument: "New document", newSheet: "New sheet", newDocumentTitle: "Untitled document", newSheetTitle: "Untitled sheet",
    search: "Search the library", kind: "Kind", allKinds: "All kinds", file: "File", project: "Project", allProjects: "All projects", noProject: "Without a project",
    empty: "Documents, sheets and pages made in your chats appear here.", nothing: "Nothing here matches that.", more: "Show more", missing: "This item is not in the library. It may have been deleted.",
    kept: "In no chat", openChat: "Open the chat it was made in",
    keep: "Keep in the library", keepHint: "This copy stays after the chat ends.", isKept: (title: string) => `A copy of “${title}” is in the library.`,
  },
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
  grid: {
    label: (title: string) => `Cells of ${title}`, cell: (column: string, row: number) => `${column}, row ${row}`, sheets: "Sheets",
    row: (row: number) => `Row ${row}`, rowAbove: "Add a row above", rowBelow: "Add a row below", removeRow: (row: number) => `Remove row ${row}`, addRow: "Add a row",
    column: (letters: string) => `Column ${letters}`, columnBefore: "Add a column before", columnAfter: "Add a column after", removeColumn: (name: string) => `Remove “${name}”`, lastColumn: "A sheet needs at least one column.",
    mostRows: (rows: number) => `A sheet has at most ${rows.toLocaleString("en-US")} rows.`, mostColumns: (columns: number) => `A sheet has at most ${columns} columns.`,
    newColumn: "Add a column", name: "Name", kind: "What it holds", kinds: { text: "Text", number: "Numbers", date: "Dates", "yes/no": "Yes or no", choice: "One of several choices" }, choices: "Choices", choicesHelp: "Separate them with commas.", add: "Add",
    undo: "Undo", nothingToUndo: "There is nothing to undo.", sortHint: (name: string) => `Sort by ${name}`, sorted: (name: string) => `Sorted by ${name}. The sheet itself keeps its order.`, unsorted: "Original order",
    unreadable: "This sheet could not be read. Correct it as text.", rowGone: "The row you were writing in was removed. What you wrote is not in the sheet.",
    clash: (byModel: boolean, row: number) => (byModel ? `The assistant changed the same row. Both are kept; look at row ${row}.` : `This row was changed in another window as well. Both are kept; look at row ${row}.`), goToRow: "Show the row",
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
    making: "Making the file", pdfHint: "Opens a tab that prints. Choose “Save as PDF” there.",
    notMade: "This could not be made. Choose another kind of file.",
    formats: { docx: "Word", pptx: "PowerPoint", xlsx: "Excel", csv: "CSV", md: "Markdown", pdf: "PDF", page: "Web page", png: "PNG", svg: "SVG", source: "Source" },
  },
  keep: {
    title: (title: string) => `Keep ${title}`, help: "This makes a file of the newest version. It replaces nothing: where the name is taken, the file gets a number.", kind: "Kind of file",
    fromIncognito: "This chat is incognito. The file stays when you close the chat.", kept: (name: string, place: string) => `Kept as ${name} in ${place}.`,
  },
  marking: {
    about: (passage: string) => `About: ${passage}`, remove: "Remove", ask: "Ask for a change", editHere: "Edit here", editPiece: (title: string) => `A part of ${title}`,
    point: "Point at a part", pointPage: "Tap the part you mean. Escape ends it.", pointBlocks: "Tap the part you mean. With Shift you can take several. Escape ends it.", choose: (passage: string) => `Choose: ${passage}`, marked: "What is marked",
    tooLong: "Mark a shorter passage: at most 8,000 characters.", changed: (title: string) => `“${title}” has changed. Mark the passage again.`,
  },
  print: { action: "Print", help: "If nothing happens, press Print, or use Share and then Print." },
  menu: {
    more: (title: string) => `More for ${title}`, rename: "Rename", renameTitle: "Rename this item", name: "Name", asText: "Edit as text", plain: "Plain text field", keepIn: "Keep in…", copyTo: "Copy to a chat", delete: "Delete",
    deleteTitle: "Delete this item?", deleteText: (title: string, versions: number) => (versions === 1 ? `Delete “${title}”? This cannot be undone.` : `Delete “${title}” and its ${versions} versions? This cannot be undone.`),
    copyHelp: "The copy holds the newest version. This one stays as it is.", copyWhere: "Where to", newChat: "A new chat", search: "Search your chats", noChat: "No chat has this in its title.", copyAction: "Copy",
    fromIncognito: "This chat is incognito. The copy stays in the other chat when you close this one.",
    present: "Present", presentHint: "Opens in a new tab. Go on with the arrow keys or a tap; N shows the notes.",
    copied: (chat: string) => `Copied to “${chat}”.`, copiedNew: "Copied to a new chat.",
  },
  /** What a person enters in a page. */
  entered: {
    noPassword: "Made by the assistant. Never type a password here.", tooMuch: "This page saves too much. Saving is off until you reload it.",
    askSheet: "Ask for a sheet", askSheetText: "Make this page as a sheet instead, so that I can fill it in.",
    read: "Let the assistant read what is entered here", readHint: "It never writes in it",
    download: "Download what was entered", clear: "Clear what was entered", clearTitle: "Clear what was entered?", clearText: (title: string) => `Everything that was entered in “${title}” goes, on all your devices. The page itself stays.`, clearAction: "Clear",
  },
  sheet: { more: (shown: number, all: number) => `The first ${shown.toLocaleString("en-US")} of ${all.toLocaleString("en-US")} rows are shown. The download has all of them.` },
  slides: {
    slide: (number: number, count: number) => `Slide ${number} of ${count}`, number: (number: number, count: number) => `${number} / ${count}`, notes: "Notes", noNotes: "This slide has no notes.",
    none: "There are no slides in this item yet.", more: (shown: number, all: number) => `The first ${shown} of ${all.toLocaleString("en-US")} slides are shown.`,
  },
} as const;
