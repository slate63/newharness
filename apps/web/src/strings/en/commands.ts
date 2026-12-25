const copyLater = (name: string) => `The copy on ${name} is deleted when it connects again.`;
export const commands = {
  inShell: "Commands: built-in shell", ranInShell: "Ran in the built-in shell", shellHelp: "Text commands and Python work. npm, compilers and other programs do not.",
  on: (name: string) => `Commands: ${name}`, ranOn: (name: string) => `Ran on ${name}`, onHelp: (name: string) => `Commands run on the computer ${name}, on a copy of the files.`,
  output: "Output", outputOf: (command: string) => `Output of ${command}`, outputTitle: "Output of a background command", cut: "Only the last 200,000 characters are shown.", nothing: "It has printed nothing yet.", nothingPrinted: "It printed nothing.", again: "Refresh",
  ended: (count: number) => (count === 1 ? "1 command ended" : `${count} commands ended`), exit: (code: number) => `Ended, exit code ${code}`, news: (handle: string) => `News of background command ${handle}`,
  saving: "Saving the state of the files", kept: "Earlier versions of files, also of deleted ones, are kept for 30 days so that you can go back. Deleting the workspace deletes them too, within about an hour.",
  runsOn: {
    title: "Where it runs", server: "This server", away: "Not connected now", gone: "A computer that is gone",
    help: "It can also run on one of your computers. You are asked again before it starts there.",
    whoReads: "It runs in the sandbox of that computer, and its keys are sent there at each start. Whoever runs that computer can read them. While it is not connected, this MCP server does not work.",
    wantsHost: (name: string, host: string) => `${name} wants to reach ${host}, which you have not allowed.`,
  },
  place: "Commands", placeLabel: "Where commands run", placeHelp: "For the commands of agents in this workspace. Only you change this.", here: "This server", notConnected: (name: string) => `${name} (not connected)`, notUsable: "A computer you can no longer use",
  moveTitle: (name: string) => `Run commands on ${name}?`, moveText: (name: string) => `Before each command ${name} gets a copy of the files in this workspace. Whoever runs that computer can read them. Conversations here are told at their next message.`, move: (name: string) => `Use ${name}`,
  backTitle: "Run commands on this server again?", backText: "Conversations here are told at their next message.", back: "Use this server",
  copyGoes: (name: string) => `The copy on ${name} is deleted, with what only lies there, such as installed packages.`, copyLater,
  clear: (name: string) => `Clear the copy on ${name}`, clearTitle: (name: string) => `Clear the copy on ${name}?`, clearText: "What lies only there is deleted, such as installed packages and what commands wrote to /tmp. The files on this server stay. The next command makes a new copy.", cleared: "The copy was cleared.", clearsLater: (name: string) => `The copy is cleared when ${name} connects again.`,
  waits: "A command waits", waitsLine: (name: string) => `${name} is not connected.`, start: (name: string) => `Start ${name}, and the command goes on by itself.`, startOrHere: { "built-in": (name: string) => `Start ${name}, or run commands here in the built-in shell.`, sandbox: (name: string) => `Start ${name}, or run commands here in the command sandbox.` }, runHere: "Run here", runHereHelp: (name: string) => `With “Run here”, all commands of this workspace run on this server from now on. ${copyLater(name)}`, skip: "Do not run it",
} as const;
