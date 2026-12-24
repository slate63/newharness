export const place = {
  label: "Where this session belongs and works", project: "Project", location: "Location", server: "Server", serverHelp: "Runs on your server, and goes on when you close this page.", computer: "This computer",
  addWorkspace: "Add a repository or files", branch: "Branch", noBranch: "No branches", gitNeedsSandbox: (reason: string) => `Cloning and git need the command sandbox or the built-in shell, and neither works on this server. A project can be uploaded instead. ${reason}`, noGit: "This workspace has no git repository.", findBranch: "Find or name a branch", onHost: "On the git host",
  newBranch: (name: string) => `Make the branch ${name}`, newBranchHelp: (from: string) => (from ? `From ${from}. Changes that are not committed come along.` : "Changes that are not committed come along."), switching: "Switching",
  switchTo: (name: string) => `Switch to ${name}`, moreBranches: "There are more branches than are listed here.",
  branchHelp: "Everything that works in this workspace is on the same branch.", projectWorkspace: "Workspace for agent work", projectWorkspaceHelp: "Chosen for you when you start agent work in this project.", none: "None",
} as const;
