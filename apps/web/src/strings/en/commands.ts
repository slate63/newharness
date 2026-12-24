export const commands = {
  inShell: "Commands: built-in shell", ranInShell: "Ran in the built-in shell", shellHelp: "Text commands and Python work. npm, compilers and other programs do not.",
  output: "Output", outputOf: (command: string) => `Output of ${command}`, outputTitle: "Output of a background command", cut: "Only the last 200,000 characters are shown.", nothing: "It has printed nothing yet.", nothingPrinted: "It printed nothing.", again: "Refresh",
  ended: (count: number) => (count === 1 ? "1 command ended" : `${count} commands ended`), exit: (code: number) => `Ended, exit code ${code}`, news: (handle: string) => `News of background command ${handle}`,
  saving: "Saving the state of the files", kept: "Earlier versions of files, also of deleted ones, are kept for 30 days so that you can go back. Deleting the workspace deletes them too, within about an hour.",
} as const;
