# Commands and keys

What you can type in the message box, and which keys do what. NewHarness has no shortcuts that work everywhere in the app. The keys below belong to the place where you are.

## In the message box

| Key | What it does |
|---|---|
| Enter | Sends the message. If the text came from a link, Enter starts a new line, and only **Send** sends |
| Shift+Enter | Starts a new line |
| `/` as the first character | Opens the list of [commands](#commands-that-begin-with-a-slash) |
| `@` at the start of a word | Opens the list of [files, things and chats](#the--character) |
| Up, Down | In an open list: moves through it |
| Enter or Tab | In an open list: takes the marked entry |
| Escape | Closes an open list, or stops dictating |
| Paste | A copied file or picture is attached |

You can also drop files on the conversation. A message can have 400,000 characters and 20 files.

On the **Send** button, the Up or Down arrow opens **Ways to send**. On a touch screen, press the button for longer. There you can choose **Send in a forked session**: the message goes on in a copy, and this conversation stays as it is.

While the model works, a message you send waits, and the model reads it as soon as the present step is done.

## Commands that begin with a slash

A command has to stand at the very beginning of the message. What follows the name goes to the command.

| Command | What it does | Where it works |
|---|---|---|
| `/name` and your text | Starts the [skill](../guide/skills.md) of that name | Chats and agent work |
| `/server:name` and values | Uses a prompt that a connected MCP server offers | Chats and agent work, while the MCP server is ready |
| `/helper:name` and a task | Hands the task to that [helper](../guide/helpers.md#use-a-helper) | Agent work |
| `/swarm` and a task | Hands the task to several helpers side by side | Chats and agent work, not in **Plan** mode |
| `/goal` and a condition | Lets the assistant work until the condition holds | In a conversation that has begun |
| `/goal` | Shows the goal | In a conversation that has begun |
| `/goal clear` | Takes the goal away | In a conversation that has begun |
| `/compact` | Compacts earlier messages now to make room. You can add what to keep | In a conversation that has begun |
| `/context` | Shows what fills the model's window | In a conversation that has begun |
| `/review` | Starts a [review](../guide/reviews.md) of the changes. You can add what to look for, up to 500 characters | Agent work that has begun |

The list shows only what works where you are. If a skill or a prompt has the same name as one of the last commands, the skill or prompt is used.

`/compact`, `/context`, `/goal` and `/review` are not sent as messages. While the model works they answer "Wait for the reply to finish, or stop it.", except for `/goal`.

**The skills that come with the app** are `/data-and-charts`, `/pdf-files`, `/plan-in-parallel`, `/presentations`, `/set-up-newharness`, `/spreadsheets`, `/word-documents` and `/write-a-skill`. A skill you switched off is not in the list.

**More about [`/swarm`](../guide/agents.md#several-at-once-swarm).** Say what the helpers are to do, or you read "Say what the helpers are to do." In a chat, helpers only read and look things up. In agent work they can also change files. Helpers work one after another when the model connection takes one request at a time.

**More about [`/goal`](../guide/agents.md#work-until-something-holds-goal).** A goal has at most 2,000 characters. When the assistant ends its work, it is asked whether the goal is reached. If it does not get there, the work pauses, and you read "Paused with the goal not reached. Say what to do differently, or choose "Go on"." In a new chat, write what to do first and set the goal afterwards.

## The @ character

Type `@` and some letters, and choose from the list:

| Entry | What happens | Where |
|---|---|---|
| A file of the workspace | Its path is put into the message | Agent work |
| A thing that an MCP server offers | It is attached to the message | Where the MCP server is ready |
| An earlier chat | A link to it is put into the message. See [Giving it a chat yourself](../guide/chats.md#giving-it-a-chat-yourself) | Not in an incognito chat. Inside a project, only chats of that project |

The list shows up to 50 files and 20 chats. Type more letters to find others.

## Menus, dialogs and panels

| Key | What it does |
|---|---|
| Escape | Closes the open menu or dialog, the side panel, or the menu on a phone. Ends the editing of a message without saving |
| Up, Down, Home, End | Moves through a menu |
| Tab | Closes a menu and goes on |

**The divider of the side panel.** Go to it with Tab. The Left and Right arrows change the width, Home makes the panel as wide as it can be, and End as narrow. A double-click gives it the usual width.

## Writing in files and items

In the editor for files of a workspace and for items in the side panel:

| Key | What it does |
|---|---|
| Ctrl+S, on a Mac Cmd+S | Saves |
| Ctrl+Z, on a Mac Cmd+Z | Takes the last change back |
| Ctrl+F, on a Mac Cmd+F | Searches in the text |
| Tab, Shift+Tab | Moves the line in or out, once you have begun to type |
| Escape, then Tab | Leaves the editor |

## Sheets

| Key | What it does |
|---|---|
| Arrows, Page Up, Page Down | Moves through the cells |
| Home, End | First and last cell of the row |
| Ctrl+Home, Ctrl+End, on a Mac with Cmd | First and last cell of the sheet |
| Tab, Shift+Tab | Next and previous cell. At the end it leaves the sheet |
| Enter or F2 | Changes the cell. Typing replaces what is in it |
| Delete or Backspace | Empties the cell |
| Ctrl+Z, Ctrl+V, on a Mac with Cmd | Takes a change back, pastes |

While you change a cell, Enter saves and goes down, Tab saves and goes right, Shift+Tab saves and goes left, and Escape leaves the cell as it was. See [Fill in a sheet](../guide/items.md#fill-in-a-sheet).

## Comments on lines

With the focus on a line number, Up and Down go to the next line, and Shift with Up or Down chooses several. With the mouse, drag over the line numbers, or hold Shift and click. See [Comments on lines](../guide/comments.md).

## Slides

The keys for presenting are in [Slides](../guide/items.md#slides).

## The terminal

| Key | What it does | Where |
|---|---|---|
| Escape, then Tab | Leaves the terminal | Terminal of the command sandbox or of a runner |
| Tab | Moves on to the next button, as elsewhere on the page | Terminal of the built-in shell |
| Shift+Page Up, Shift+Page Down, Shift+Home, Shift+End | Scrolls | Terminal of the built-in shell |
| Enter | Runs the line | Terminal of the built-in shell |
| Shift+Enter | Starts a new line | Terminal of the built-in shell |
| Ctrl+C | Stops the running line, if nothing is selected | Terminal of the built-in shell |

In a terminal of the command sandbox or of a runner, all other keys go to the program that runs there. See [The terminal](../guide/terminals.md#keyboard-and-screen-readers).

## Reading aloud

While a reply is read, the page follows the voice. A key that scrolls the page ends the following, and the voice goes on.
