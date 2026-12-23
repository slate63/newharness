/** Folders of the machine that runs the server. They hold people's real files, so each text says no more than what is done with them. */
export const folders = {
  title: "Folders of the server's machine", lead: "Work can happen in these folders themselves. Files are changed where they are.",
  notMounted: (place: string) => `No folder is mounted yet. Add a line such as -v /volume1/papers:${place}/papers to the command that starts the container, then start it again.`,
  more: "More than 50 folders are there. Only the first 50 are shown.", empty: "This folder is empty. If that is wrong, check the path in the command that starts the container.",
  toModel: "What the assistant reads here goes to the model you use.", noUndoYet: "There is no undo in these folders yet. Keep a copy of what matters.",
  access: (name: string) => `What is allowed in ${name}`, rights: { off: "Off", read: "Read only", change: "May change" }, ready: "Ready",
  people: "Who may use it", peopleHelp: "Only the people you choose can use a folder. Being an administrator is not enough.", nobody: "Choose at least one person.",
  onServer: (name: string) => `On the server: ${name}`, whereTheyAre: "Files are changed where they are.", readOnly: "For reading only.", noUndo: "There is no undo in this folder yet. Keep a copy of what matters.",
  workspacesLead: "A workspace is a folder on the server where agent work happens. Only you can see it, unless it is a folder of the server's machine, which others may use too.",
  notExported: "Folders of the server's machine are not in it either: only single files can be downloaded there.", notDeleted: "Files in folders of the server's machine stay where they are.",
  gitThere: "Use git on the machine where this folder is kept.",
  removeTitle: (name: string) => `Remove ${name} from your workspaces?`, removeText: "Only the entry here goes away. The files stay where they are. Conversations that used it stay, but cannot go on.",
} as const;
