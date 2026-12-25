export const terminals = {
  title: "Terminal", openHint: "A shell of your own in this workspace", list: "Terminals", open: "New terminal", opening: "Opening the terminal", close: "Close", closeNamed: (name: string) => `Close ${name}`,
  none: "No terminal is open here. One that you open goes on when you leave this page.",
  noCommands: "Commands cannot run on this server, so there is no terminal.", noRunner: "The commands of this workspace run on another computer. There is no terminal for that yet.",
  busy: "a command is running", ended: "ended", exit: (code: number) => `The shell ended with exit code ${code}.`, over: "This terminal has ended.",
  offline: "No connection. The program goes on.", restarted: "The server was restarted. Open a new terminal.", cut: "[Earlier output is not kept.]", failed: "The terminal could not be loaded.",
  screen: (name: string) => `${name}. Press Escape, then Tab to leave it.`,
  output: (name: string) => `Output of ${name}`, builtIn: "This is the built-in shell: text commands and python3.", line: "Command", lineHint: "Type a command", run: "Run", stop: "Stop", waits: "Wait until this line is done, or stop it.",
  add: "Add to message", added: "The selected text was added to your message as terminal.txt.", copy: "Copy", readAloud: "Read the output aloud", leave: "Escape, then Tab leaves the terminal.",
  link: "This address stands in the output of a terminal.", assistant: "Commands of the assistant",
} as const;
