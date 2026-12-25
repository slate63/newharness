export const devices = {
  title: "Computers", lead: "A runner is an optional second copy of this app on a computer that can run programs safely, such as a Linux machine or a PC with Docker. Everything else works without it.",
  add: "Add a runner", none: "No computer has been added.", notYours: "You cannot add computers on this server. The administrator decides who may.",
  kinds: { runner: "Runner", desktop: "Desktop app" }, connected: (kind: string) => `${kind}, connected`, away: (kind: string, when: string) => `${kind}, not connected. Last seen: ${when}`,
  abilities: { commands: "Commands", programs: "MCP servers that are programs" }, runs: (what: string) => `Runs: ${what}`, runsNothing: "Runs nothing at the moment.", version: (version: string) => `Version ${version}`, words: "Its words",
  everyone: "Everyone here", everyoneHelp: "Everyone with an account may use it. Their files are copied to it when they do.", everyoneOff: "Only you may use it.", fromOthers: "Open to everyone here",
  rename: "Rename", renameLabel: (name: string) => `Rename ${name}`, renameTitle: (name: string) => `Rename ${name}`, name: "Name",
  removeLabel: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, removeText: "Workspaces that run commands there go back to this server. Its copies are deleted now if it is connected; otherwise they stay there until you delete its volume.", removed: (name: string) => `${name} was removed.`,
  command: "Command", addText: "Run this on the other computer. It needs Docker.", copyCommand: "Copy the command", valid: "Valid for 60 minutes, once.", patience: "Docker first loads the image, which can take a few minutes.", keepSecret: "Until it is used, whoever has this command can add a computer in your name.",
  onlyHere: (address: string) => `The other computer would look for this server at ${address}, which leads to itself. Open NewHarness by an address that works from there, and make the command again.`, reaches: (address: string) => `The other computer looks for this server at ${address}.`,
  waiting: "Waiting for the computer", joined: (name: string) => `${name} is connected.`, joinedWords: (words: string) => `Its words are: ${words}. The same words stand in its log.`,
  whoReads: "Whoever runs that computer can read the files that commands use. What you allow in the browser runs on that computer, inside its sandbox.", mounts: "Mount only folders there that this server may change.",
  who: { title: "Computers", label: "Who may add computers", help: "A computer that somebody adds can later run commands and programs for this server. Computers that are here already stay.", choices: { nobody: "Nobody", administrators: "Administrators", everyone: "Everyone" } },
} as const;
