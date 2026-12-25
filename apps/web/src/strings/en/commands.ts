export const commands = {
  inShell: "Commands: built-in shell", ranInShell: "Ran in the built-in shell", shellHelp: "Text commands and Python work. npm, compilers and other programs do not.",
  output: "Output", outputOf: (command: string) => `Output of ${command}`, outputTitle: "Output of a background command", cut: "Only the last 200,000 characters are shown.", nothing: "It has printed nothing yet.", nothingPrinted: "It printed nothing.", again: "Refresh",
  ended: (count: number) => (count === 1 ? "1 command ended" : `${count} commands ended`), exit: (code: number) => `Ended, exit code ${code}`, news: (handle: string) => `News of background command ${handle}`,
  saving: "Saving the state of the files", kept: "Earlier versions of files, also of deleted ones, are kept for 30 days so that you can go back. Deleting the workspace deletes them too, within about an hour.",
  runsOn: {
    title: "Where it runs", server: "This server", away: "Not connected now", gone: "A computer that is gone",
    help: "It can also run on one of your computers. You are asked again before it starts there.",
    whoReads: "It runs in the sandbox of that computer, and its keys are sent there at each start. Whoever runs that computer can read them. While it is not connected, this MCP server does not work.",
    wantsHost: (name: string, host: string) => `${name} wants to reach ${host}, which you have not allowed.`,
  },
} as const;
