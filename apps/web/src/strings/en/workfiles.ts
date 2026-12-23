/** A list of names that stays short. */
const some = (names: readonly string[]): string => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

export const workfiles = {
  title: "Workspace files", button: "Workspace", openHint: "Shows the files of the workspace beside the conversation", noWorkspace: "The workspace of this conversation no longer exists.",
  newFile: "New file", newFolder: "New folder", add: "Add files", adding: (done: number, of: number) => `Adding files: ${done} of ${of}`, addingNow: "Wait until the files are added.",
  dropHere: (folder: string) => `Add to ${folder}`, readOnly: "This folder is only for reading.", most: "Only the first 10,000 are shown.", linkHelp: "Links are shown, but not followed or changed here.",
  actions: (name: string) => `Actions for ${name}`, open: "Open", rename: "Rename", move: "Move", remove: "Delete", history: "History", download: "Download",
  name: "Name", create: "Create", nameWrong: "A name cannot hold a slash, and it cannot be . or ..", fileExists: "There is already a file with that name.", folderExists: "There is already a folder with that name.",
  renameTitle: (name: string) => `Rename ${name}`, moveTitle: (name: string) => `Move ${name}`, moveHere: "Move here", isHere: "It is in this folder already.", noFolders: "There are no folders in here.", chooseFolder: "Choose a folder",
  renamed: (from: string, to: string) => `Renamed ${from} to ${to}.`, moved: (from: string, to: string) => `Moved ${from} to ${to}.`, removed: (path: string) => `Deleted ${path}.`, removedForGood: (path: string) => `Deleted ${path} for good.`,
  undo: "Undo", undone: "The change was undone.", undoTitle: "Undo this change?", undoTooLarge: "What is there now is too large to keep. The undo deletes it for good.", undoNoRoom: "There is no room to keep what is there now. The undo deletes it for good.",
  holdsFiles: (count: number) => (count === 1 ? "Delete the folder and the file in it?" : `Delete the folder and the ${count.toLocaleString("en")} files in it?`), canUndo: (path: string) => `${path} goes with everything in it. You can undo this afterwards.`,
  tooLarge: "Too large to undo. Delete for good?", noRoom: "There is no room to keep this for an undo. Delete for good?", forGood: "Delete for good",
  actsLater: "This file can make programs run or change what the assistant is told.", helper: "A helper is working on this file.",
  verbs: { save: "Save", create: "Create", rename: "Rename", move: "Move", remove: "Delete", add: "Add" }, ask: (verb: string, name: string) => `${verb} ${name}?`, anyway: (why: string, verb: string) => `${why} ${verb} anyway?`,
  replaceTitle: "Replace what is there?", replace: "Replace", replaceOne: (name: string) => `There is already a file with that name. Replace ${name}?`, replaceMany: (names: readonly string[]) => `There are already files with these names: ${some(names)}. Replace them?`,
  addTitle: "Add these files?", addActsLater: (names: readonly string[]) => `${names.length === 1 ? "This file" : "These files"} can make programs run or change what the assistant is told: ${some(names)}. Add anyway?`, addHelper: (names: readonly string[]) => `A helper is working on ${names.length === 1 ? "this file" : "these files"}: ${some(names)}. Add anyway?`,
  added: (count: number, folder: string) => `Added ${count === 1 ? "1 file" : `${count} files`} to ${folder}.`, tooMany: "You can add at most 500 files at once. None were added.", tooLargeToAdd: (name: string) => `${name} is larger than 200 MB, so it was not added.`,
  isFolder: (name: string) => `${name} is a folder. Only files can be added here.`, notAdded: (name: string, why: string) => `${name} was not added. ${why}`, andMore: (count: number) => (count === 1 ? "1 more was not added." : `${count} more were not added.`),
  cutOff: (left: number) => `The connection to the server was lost. ${left === 1 ? "1 file was" : `${left} files were`} not added.`,
  historyTitle: (name: string) => `History of ${name}`, keptFor: "Kept for 30 days.", noHistory: "Nothing is kept of this name. Changes that commands make are not listed.", notKept: "Not kept",
  acts: { made: "Made", changed: "Changed", moved: "Moved", removed: "Deleted" }, by: { person: "by you", assistant: "by the assistant" },
  edit: {
    label: (path: string) => `Text of ${path}`, edited: "Edited", nothing: "There is nothing to save.", undoAll: "Undo my changes", undoneAll: (path: string) => `Your changes to ${path} were taken back.`, bringBack: "Bring them back",
    mixed: "This file mixes two kinds of line ends. Saving makes them all alike.", tooLong: "This text is too long to save. A file that is edited here may have 1,000,000 characters.",
    leaveTitle: "Leave without saving?", leaveText: (path: string) => `Your changes to ${path} are not saved.`, leave: "Leave", stay: "Stay",
    deleted: "This file was deleted while you were editing.", saveAgain: "Save it again",
    changed: (byAssistant: boolean) => (byAssistant ? "The assistant changed this file while you were editing." : "This file was changed while you were editing."), noText: "It can no longer be edited here.",
    keepMine: "Keep mine", takeTheirs: "Take theirs", choose: "You can join both in your text. Then choose which one to keep.", theirs: "In the file now", mine: "Your text", next: "Next difference", takeLines: "Use these lines",
  },
  deletedFiles: "Deleted files", deletedLead: (folder: string) => `Give the name of a file that was deleted from ${folder}, or that was in a folder there, for example src/app.ts.`, showHistory: "Show its history",
} as const;
