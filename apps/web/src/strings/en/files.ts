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
  sizes: {
    line: (whole: boolean, bytes: string, files: string | null) => `${whole ? "About" : "At least"} ${bytes}${files === null ? "" : ` in ${files}`}, before packing.`, files: (count: number, shown: string) => (count === 1 ? "1 file" : `${shown} files`),
    git: "Git history", packages: "Installed packages", part: (name: string, bytes: string) => `${name} (${bytes})`, counting: "Counting the files", downloadFolder: "Download this folder", folderTitle: (name: string) => `Download the folder ${name}`,
    busy: "An agent is working here, so files may be caught half changed.", again: "If a download breaks off, start it again. It cannot be continued.",
  },
  changes: {
    notHere: "This server cannot take snapshots. This is what the assistant wrote with its own tools. It cannot be undone here.", workspaceTooLarge: "The workspace is larger than 2 GB, so there are no snapshots. Changes by commands are not in this list.",
    failed: (reason: string) => `No snapshot could be taken: ${reason}`, expired: "The snapshots of this conversation are over 30 days old and gone.", nothingYet: "Nothing yet. What the assistant changes appears here.",
    since: (day: string) => `Since ${day}.`, tooLarge: "Too large to show here.", noLines: "No lines were added or removed.", nothingToGoBackTo: "No earlier files are kept here, so only the conversation can go back.",
  },
  servers: {
    title: "MCP servers in this workspace", lead: "From its file .mcp.json. None of them runs until you add it.", add: "Add", addNamed: (name: string) => `Add ${name}`, notNow: "Not now", notNowNamed: (name: string) => `Not now: ${name}`, declined: (count: number) => `Not now (${count})`,
    remove: "Remove", removeNamed: (name: string) => `Remove ${name}`, states: { added: "Added", changed: "Changed" }, before: "Before", now: "Now", hiddenChange: "Something changed that is not shown here: a value that looks secret, or a setting NewHarness does not use.",
    writes: "It can read and change this workspace's files.", onScreen: "Open it on the MCP screen", remote: "NewHarness contacts this address for you. It receives what the assistant sends to its tools, and any values you give.", program: "NewHarness runs this command for you in the sandbox. A package that npx or uvx names is downloaded from the public registry first. Apart from that it has no network.",
    needed: (name: string) => `Fill in ${name} first.`, fromFile: "From the file. You can change it. Left empty, the value from the file is used.", mayBeEmpty: "You can leave it empty.", emptyKeeps: "You can leave it empty. If you gave one before, that stays.",
    secretFromFile: "Leave it empty to use the value from the file, if it holds one.", secretAgain: "Leave it empty to use the value from the file, also if you gave one of your own before. If the file holds none, your own stays.",
  },
} as const;
