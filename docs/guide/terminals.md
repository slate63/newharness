# The terminal

Open a shell of your own in a workspace, in the browser. You can start programs there, watch them, answer them and stop them.

## Open one

- In a conversation that works in a workspace, press **Terminal** at the top. It opens beside the conversation.
- On the page of a workspace, press **Terminal**. It opens on a page of its own.

**New terminal** opens another one. A dot beside its name means that a program is running in it. **Close** ends the terminal and everything in it.

A terminal goes on when you leave the page, close the browser or lose the connection. Come back and you see what was printed meanwhile, as far as it is kept: about the newest 256 KB. Two pages can show the same terminal. The one you click into sets its size.

A terminal ends when you type `exit`, when nobody used it for 12 hours, when you are signed out everywhere, and when the server restarts. You can have 4 running at a time, and the whole server 12.

## What it can do

It runs in the same command sandbox as the commands of the assistant, with Python, Node, git and the common tools of Linux. It sees the files of the workspace and nothing else of the server. It reaches only the hosts that are allowed for that workspace. In a folder that you may only read, it can only read.

- Long output opens in `less`: Space goes on, `q` leaves. There is no `vim`. Edit files on the page of the workspace.
- Start files such as `.bashrc` and `.profile` in the workspace are not read.
- Your terminals of one workspace share a `/tmp` of their own, which the assistant does not see. It stays until the workspace is deleted.
- Commits carry the name and address that you saved for git. Without them they carry "Assistant".
- While a program is running, the branch cannot be switched and nothing can be pulled. Stop the program first.

**Settings of other tools are protected.** Files such as `.vscode` or `.mcp.json` can make a program run something later. One that exists cannot be changed in the terminal. One that is new is taken away again when the terminal ends, and its last line says so. You find it in the history of the workspace's files and can bring it back from there.

## On a server without the command sandbox

Many NAS systems cannot confine programs. There the terminal is the [built-in shell](commands.md#what-the-built-in-shell-can-do), and it takes one line at a time. Type a command in the field below the output and press Enter. **Run** does the same.

- The folder you are in and the variables you set stay from line to line. The folder stands before each line. A line that leaves the workspace is followed by one that starts in `/workspace` again.
- What a line prints appears when the line is done.
- **Stop**, or Ctrl+C in the field, ends the line that runs. After 300 seconds it ends by itself.
- The next line waits until the one before it is done. The assistant's commands and yours take turns too, so a line can wait up to a minute.
- Shift+Enter begins a second row, for a loop or a longer text. All rows run together.
- `exit` ends the terminal.

There are no programs that draw on the screen, nothing goes on in the background, and there is no network. Protected files cannot be written at all.

## On a runner

When the commands of a workspace run on [another computer](computers.md), its terminals open there too, with everything a terminal can do. The files stay on the server, and the terminal works on a copy.

- What you change comes back a moment after a command or an editor has ended, every 30 seconds while one goes on, and when the terminal ends. What you or the assistant change on the server is brought there within a few seconds.
- When both sides changed a file, the one on the server stays. The terminal names it.
- A new settings file of another tool is taken away at the next of these moments, not only when the terminal ends, and it is not kept in the history.
- What git ignores, such as `node_modules`, and `/tmp` stay on that computer.
- Commits carry "Assistant", also when you saved a name for git.
- A host that you allow or take away counts for the next terminal, not for one that is open.
- When the connection breaks for less than 30 seconds, the terminal goes on and nothing is lost. After that it ends.

## With the assistant

The assistant sees nothing of your terminal and types nothing into it. To show it something, select the text and press **Add to message**: up to 20,000 characters go with your next message as `terminal.txt`.

Under the terminal, **Commands of the assistant** lists what the assistant left running in this conversation, with its output and **Stop**.

## Keyboard and screen readers

Every key goes to the program, Tab and Escape too. In the built-in shell only the field takes what you type, and Tab moves on as usual. To leave the terminal with the keyboard, press Escape, then Tab. The speaker below the terminal switches on **Read the output aloud** for a screen reader. This browser remembers it.

A web address in the output can be clicked. You see the whole address first and decide whether to open it.

## When it does not work

| What you see | What it means |
|---|---|
| "Commands cannot run on this server, so there is no terminal." | Ask the administrator. **Server settings**, **Commands** says why |
| "Wait until this line is done, or stop it." | The built-in shell runs one line at a time |
| "Another command is running. Try again in a minute." | A small server runs one or two commands at the same time, for everybody |
| "The connection to … was lost, so this terminal ended." | The other computer was away for more than 30 seconds. What it changed comes back with the next command or terminal there |
| "A command is running on …. Open the terminal when it is done." | On another computer a terminal opens only between two commands of the assistant |
| "No connection. The program goes on." | The page connects again by itself |
| "The server was restarted. Open a new terminal." | What ran in it has ended. The files are still there |
| "[Earlier output is not kept.]" | More was printed than is kept. Write long output into a file |
| "A command is still running in a terminal of this workspace. Stop it first." | Press Ctrl+C in that terminal, or close it |
