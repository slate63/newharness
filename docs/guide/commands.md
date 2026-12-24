# Commands

The assistant can run commands to work with files: count, search, change many at once, make a chart, or build an Excel file. In a chat it asks once, and the commands see only the folder of that chat. In agent work they see the workspace, and the permissions you chose say when you are asked.

## Where they run

| Place | When | What works |
|---|---|---|
| **The command sandbox** | Where the kernel of the server can confine programs | Python, Node, git and the common tools of Linux. The network only for hosts that you allow |
| **The built-in shell** | Where it cannot, as on many NAS systems | Text and file commands, and Python. See below |

The administrator sees under **Server settings**, **Commands** which of them the server has. In agent work with the built-in shell, **Commands: built-in shell** stands beside the permissions. On a phone it stands in the menu of the permissions. The step of a command says "Ran in the built-in shell" when you open it.

## What the built-in shell can do

- The usual text and file commands, such as `grep`, `sed`, `sort`, `awk` and `find`, with pipes and loops, and `jq`
- `sqlite3`, `tar`, `zip` and `unzip`
- `python3` with numpy, pandas, matplotlib, openpyxl, python-docx, python-pptx, pypdf, reportlab, xlsxwriter, lxml and Pillow

It cannot run programs, such as `npm`, `node`, `git` or a compiler. Nothing can be installed, there is no network, and nothing goes on in the background. When the assistant works on a program there, it cannot run the program's tests, and it is asked to tell you what it could not check.

| What you see | What it means |
|---|---|
| "not available here. This server runs commands in a small built-in shell" | The command is a program. Ask for the same with Python |
| "No module named" and "Nothing can be installed here" | That Python library is not there |
| "Stopped after 300 seconds." | What was printed and saved until then is kept. Ask for the work in parts |
| "Stopped: it needed more than 1 GB of memory." | Ask to work on a part of the data at a time |
| "Another command is running. Try again in a minute." | A small server runs one or two commands at the same time, for everybody |
| "This is switched off now." | The administrator switched the built-in shell off |

It is a strong guard rail, not a guarantee against a determined attack.
