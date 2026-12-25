# Commands

The assistant can run commands to work with files: count, search, change many at once, make a chart, or build an Excel file. In a chat it asks once, and the commands see only the folder of that chat. In agent work they see the workspace, and the permissions you chose say when you are asked.

## Where they run

| Place | When | What works |
|---|---|---|
| **The command sandbox** | Where the kernel of the server can confine programs | Python, Node, git and the common tools of Linux. The network only for hosts that you allow |
| **The built-in shell** | Where it cannot, as on many NAS systems | Text and file commands, and Python. See below |

In the command sandbox a command is stopped after 120 seconds, unless the assistant runs it [in the background](files.md#commands-in-the-background). In the built-in shell it is stopped after 300 seconds.

The administrator sees under **Server settings**, **Commands** which of them the server has. In agent work with the built-in shell, **Commands: built-in shell** stands beside the permissions. On a phone it stands in the menu of the permissions. The step of a command says "Ran in the built-in shell" when you open it. A workspace can also run its commands on [another computer](computers.md).

## What the built-in shell can do

- The usual text and file commands, such as `grep`, `sed`, `sort`, `awk` and `find`, with pipes and loops, and `jq`
- `sqlite3`, `tar`, `zip` and `unzip`
- `git status`, `diff`, `log`, `show`, `add`, `commit`, `branch`, `switch` and `restore`, in a cloned workspace
- `python3` with numpy, pandas, matplotlib, openpyxl, python-docx, python-pptx, pypdf, reportlab, xlsxwriter, lxml and Pillow

It cannot run programs, such as `npm`, `node` or a compiler. Nothing can be installed, there is no network, and nothing goes on in the background. When the assistant works on a program there, it cannot run the program's tests, and it is asked to tell you what it could not check.

| What you see | What it means |
|---|---|
| "not available here. This server runs commands in a small built-in shell" | The command is a program. Ask for the same with Python |
| "No module named" and "Nothing can be installed here" | That Python library is not there |
| "Stopped after 300 seconds." | What was printed and saved until then is kept. Ask for the work in parts |
| "Stopped: it needed more than 1 GB of memory." | Ask to work on a part of the data at a time. A server with 2 GB of memory or less gives a command only half of that |
| "The built-in git knows only" | Fetch, pull and push are buttons on the page of the workspace. For anything else, use git on your own computer |
| "This would change ..., which is protected." | That branch has other settings of tools, such as `.vscode`. Switch with the button on the page of the workspace |
| "Another command is running. Try again in a minute." | A small server runs one or two commands at the same time, for everybody |
| "This is switched off now." | The administrator switched the built-in shell off |

It is a strong guard rail, not a guarantee against a determined attack.

## Git without the sandbox

Workspaces can be cloned, fetched, pulled and pushed there too, with a small git of the server's own. You use the same buttons. The differences:

- **A clone brings the newest 50 commits of one branch.** **Fetch all history** on the page of the workspace brings the rest, and the other branches come with **Fetch**.
- **Pull only moves forward, and push never forces.** When both sides have commits of their own, merge at the git host.
- **Large files that Git LFS keeps elsewhere, and repositories inside a repository, are not fetched.** The page of the workspace says so.
- **A repository may be up to 200 MB as the host sends it, with up to 100,000 files.**

| What you see | What to do |
|---|---|
| "This repository is too large for the built-in git." | Download it as a .zip file from the git host and upload that |
| "The two histories have parted." | Push your commits to a new branch, and merge at the git host |
| "The git host has commits on main that are not here." | Press **Pull**, then **Push** |
| "Only the newest commits are here, and the git host has none of them." | Press **Fetch all history**, then **Push** |
| "waiting for its turn" | Another clone, fetch, pull or push is running on this server. Yours begins by itself |
