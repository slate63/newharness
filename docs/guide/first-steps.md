# First steps

This page takes you from an invitation to your first chat, and shows where things are. You need the address of the server and a code from whoever looks after it, who is called the administrator here.

## Signing in for the first time

1. Open the address of your server in a browser, for example `https://assistant.example.com`.
2. Press **I have an invitation code**.
3. Enter the **Invitation code**. It works once, and for 7 days.
4. Choose a **Username**: up to 40 letters, digits, dots, dashes or underscores.
5. Choose a **Password** of at least 10 characters, and enter it again.
6. Press **Create my account**.

Perhaps the administrator made the account for you. Then sign in with the username and password you were given.

- **A second factor.** Some servers ask you to add one before anything else opens. You need an authenticator app, which shows a new six-digit code all the time. You can also add one yourself in **Settings**, under **Account and sessions**.
- **A forgotten password.** The server sends no e-mail. Ask the administrator for a reset code, which works for 24 hours. Then press **I have a reset code** on the sign-in page.
- **Too many wrong attempts.** You have to wait before the next one, up to 15 minutes.

Other people on the server cannot see your conversations. **Whoever runs the server can read what is stored on it.** [Privacy](../privacy.md) says what is kept and what can leave the server.

## Your first chat

1. Press **New chat** in the menu at the side.
2. Write what you want in the message box.
3. Press Enter. Shift and Enter starts a new line.

The reply appears as it is written. **Stop** ends it early, and what has arrived stays. The chat gets a title after the first reply. You can change it with **Rename**.

If the page says that no model is connected, nothing can answer yet. The administrator has to add a model first.

Before you send the first message, you can also choose:

- **The model**, if there is more than one. The list says which machine each one runs on. See [Chats](chats.md) for a model of your own and for changing it later.
- **Reasoning effort**, for models that can think before they answer. More effort takes longer.
- **The web**, with the globe, if the administrator allows it. See [The web](web.md#using-it-in-a-conversation).
- **Project**, to keep the chat with others on the same subject. See [Projects](projects.md).
- **Instructions for this chat**, for example "answer in Swedish and keep it short". They are fixed once the chat starts.
- **Incognito**, described [below](#incognito).

What should hold for every conversation goes in **Settings**, under **General**, as **Instructions for every conversation**. When you change it, open conversations are read again once, which can take a while.

## Finding your way

**The menu at the side** holds:

- **New chat**, and **Agent** for new [agent work](agents.md),
- **Search conversations**,
- **Library**, with everything made in your conversations. See [The library](items.md#the-library),
- **Projects**,
- your conversations: pinned ones first, then today's, then earlier ones. **Show archived** adds those you put away,
- **Settings** at the bottom. A number there counts what is waiting for you.

On a phone or in a narrow window, the menu is behind the button **Open the menu**.

**The menu of a conversation** is at the end of its row. There you can rename, pin, move, export, archive or delete it. Deleting cannot be undone. If something was made in the conversation, you are offered to keep it in the library.

**The side panel** opens beside the conversation, from the buttons above it. It shows [documents, sheets and pages](items.md) made there and [files](files.md). In agent work it also has the workspace, a [terminal](terminals.md) and the changes. Drag its edge to change its width.

### Searching

**Search conversations** looks in titles and messages, and shows up to 50 results, newest first. Press one to open the conversation at that message. It looks for your words as you wrote them, not for their meaning, so try another word if nothing matches. Incognito chats are not found.

The assistant can also look something up in your earlier chats. See [Finding what was said in an earlier chat](chats.md#finding-what-was-said-in-an-earlier-chat).

### The message box

| What you do | What happens |
|---|---|
| Type `/` at the start | A list opens with your [skills](skills.md) and some commands |
| Type `@` | A list opens with earlier chats, things MCP servers offer and, in agent work, files |
| Press the paper clip | You attach files |
| Rest the mouse on the send button | More ways to send appear, such as **Send in a forked session** |

In both lists, the arrow keys move, Enter chooses and Escape closes.

**Send in a forked session** goes on in a copy of the conversation. The one you are in stays as it is. This is useful for a side question.

You can also [dictate](voice.md#dictating) or [talk](voice.md#talking), if the server has models for speech.

A small meter shows how full the model's memory for this conversation is. See [When a conversation gets long](agents.md#when-a-conversation-gets-long), which holds for chats too.

## Changing a message or a reply

- **Edit message**, below your message, lets you write it again. **Send edited message** gets a new reply.
- **Answer again**, below a reply, gets another reply to the same message. **Answer again with another model** does it with a model you choose.

Nothing is lost by this. The old version stays, and everything that followed it. Two arrows and a number such as "1 / 2" appear, and switch between the versions. What you write next follows the version you are looking at.

Wait until the reply is finished, or stop it, before you do either.

In agent work, another version of the conversation does not change the files back. For that there is [Going back](agents.md#going-back).

## Attaching files

Press the paper clip, drop files on the page, or paste them. A message takes up to 20 files of up to 100 MB each.

| What you attach | What the assistant gets |
|---|---|
| Text, Word, Excel, PowerPoint, PDF | The text. Of a PDF, that of the first 2,000 pages |
| A picture | The picture, if the model can see. See [Pictures](pictures.md) |
| A scanned PDF | Up to 8 pages as pictures, if the model can see and commands can run. Otherwise nothing |
| Anything else | The model cannot read it. Commands may still be able to use it |

A short text is read whole. A long one is stored, and the model reads parts of it. The file says which it is. With a long file, ask about something definite, because the model may miss what it did not look up.

**Private** on a file means that nothing from this conversation is proposed for [memory](memory.md). A chat with such a file is also never found when the assistant searches your earlier chats. The model still reads the file.

## Incognito

Turn on **Incognito** before you send the first message. It cannot be turned on later.

- The conversation is held in the server's memory and is not written to its database. It is not in your history or in any search, and nothing remembered is used or added.
- It is wiped when you choose **Close and forget**, when the server restarts, or about a minute after the last page showing it was closed. Loading the page again within that minute is fine.
- It cannot be exported or shared, and there is no research in it. To keep something that was made there, choose **Keep in the library** in the menu of the item.

Incognito does not hide everything. The model still receives your text, also when it runs on another machine. The server's connection log still says which hosts were reached, though not what was sent. In agent work, files that were changed in the workspace stay changed.

## A chat or agent work?

| | Chat | Agent work |
|---|---|---|
| Good for | Questions, texts, one document or table | Longer work on many files, or on a program |
| Files | A folder of its own, which goes with the chat | A workspace, which stays |
| Commands | You are asked once for each chat. They have no network | Depends on the [permissions](agents.md#how-much-it-may-do) you choose |
| Changes to files | New files to download, items in the side panel | A list of changes, which you can look at and undo |

If in doubt, begin with a chat. **Continue as agent work** in its menu makes agent work from it later. The new conversation starts from a summary, so details can be missing. The chat stays as it is. See [Going on as agent work](files.md#going-on-as-agent-work).

## Good to know

Models make mistakes, and state them as confidently as what is right. Check what matters. How good the answers are depends on the model your server uses. On a busy server a message may wait until the model is free, and the page says so.

## Where to go next

- [Agent work](agents.md): letting the assistant do longer work in a folder.
- [Projects](projects.md): instructions, notes and files for one subject.
- [Memory](memory.md): what the assistant remembers about you, and how to change it.
- [Documents, pages and code in the side panel](items.md): writing together.
- [Skills](skills.md): instructions for tasks that come back.
- [Notifications](notices.md): being told when something is ready.
- [On the home screen of a phone](phone.md).
