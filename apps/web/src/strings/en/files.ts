export const files = {
  title: "Files", button: (count: number) => `Files (${count})`, openHint: "Files made in this conversation", openNamed: "Open this file",
  count: (count: number) => (count === 1 ? "1 file" : `${count} files`), newest: "Only the newest 500 are listed.", none: "No files were made here yet.",
  goWithChat: "These files go when the chat is deleted.", goWhenClosed: "These files go when you close this conversation.", stayInWorkspace: "Files in the workspace stay there when this conversation is deleted. Files that tools handed over go with it.",
  open: "Open", download: "Download", downloadAll: "Download all", attach: "Attach to my message", back: "All files", moreFiles: (count: number) => (count === 1 ? "1 more file" : `${count} more files`),
  gone: "This file is no longer there.", notShown: "This kind of file cannot be shown here. Download it.",
  /** Several stand on one screen, so each button names its file. */
  of: (action: string, name: string) => `${action}: ${name}`,
  keep: "Keep", keepTitle: (name: string) => `Keep ${name}`, keepText: "This makes a copy. It replaces nothing: where the name is taken, the copy gets a number.", keepWhere: "Where to",
  places: { project: "A project", workspace: "A folder of a workspace", panel: "The side panel" }, placeHelp: { project: "As a reference file for every chat in it", workspace: "Where agent work can use it", panel: "Shown beside this conversation. It is deleted with it" },
  project: "Project", folder: "Folder", folderHelp: "Leave it empty for the top. A folder that does not exist is made.", nowhere: "You have no project and no workspace yet. Make one, and you can keep files in it.",
  kept: (name: string, place: string) => `Kept in ${place} as ${name}.`, inPanel: "the side panel",
  copyToWorkspace: (count: number) => (count === 1 ? "Copy the file into the workspace" : `Copy the ${count} files into the workspace`), copyHelp: "The copies go into the folder from-chat.",
} as const;
