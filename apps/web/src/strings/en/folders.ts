/** Folders of the machine that runs the server. They hold people's real files, so each text says no more than what is done with them. */
export const folders = {
  title: "Folders of the server's machine", lead: "Work can happen in these folders themselves. Files are changed where they are.",
  notMounted: (place: string) => `No folder is mounted yet. Add a line such as -v /volume1/papers:${place}/papers to the command that starts the container, then start it again.`,
  more: "More than 50 folders are there. Only the first 50 are shown.", empty: "This folder is empty. If that is wrong, check the path in the command that starts the container.",
  toModel: "What the assistant reads here goes to the model you use.", canGoBack: "Under Changes, each file the assistant changed can be put back for 30 days, as long as nobody changed it since.",
  access: (name: string) => `What is allowed in ${name}`, rights: { off: "Off", read: "Read only", change: "May change" }, ready: "Ready",
  people: "Who may use it", peopleHelp: "Only the people you choose can use a folder. Being an administrator is not enough.", nobody: "Choose at least one person.",
  onServer: (name: string) => `On the server: ${name}`, whereTheyAre: "Files are changed where they are.", readOnly: "For reading only.",
  workspacesLead: "A workspace is a folder on the server where agent work happens. Only you can see it, unless it is a folder of the server's machine, which others may use too.",
  notExported: "Folders of the server's machine are not in it either: only single files can be downloaded there.", notDeleted: "Files in folders of the server's machine stay where they are.",
  putBack: "Put back", putBackTitle: "Put this file back?", singly: "In this folder, put single files back under Changes.",
  putBackText: (path: string, status: "added" | "modified" | "deleted") => `${status === "added" ? `${path} was not there before, so it goes away again. If it was moved there, it goes back to its old place.` : `${path} goes back to what it was before the assistant changed it.`} This counts for everyone who uses the folder. If somebody changed the file since, it stays as it is.`,
  gitThere: "Use git on the machine where this folder is kept.",
  removeTitle: (name: string) => `Remove ${name} from your workspaces?`, removeText: "Only the entry here goes away. The files stay where they are. Conversations that used it stay, but cannot go on.",
} as const;
