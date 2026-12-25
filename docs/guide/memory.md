# Memory

The assistant can remember short facts and preferences, so that you need not repeat them. For example: "I prefer metric units" or "My team meets on Tuesdays". You decide what is kept, and see all of it under **Settings**, **Memory**.

Your memories are yours. Other people on the server do not see them. As with everything here, whoever runs the server can read what is stored on it.

## When you are asked

At first, nothing is kept without your yes. A proposal comes about in two ways:

- The assistant proposes something during a conversation, for example because you asked it to remember it.
- About three minutes after a conversation has gone quiet, the model looks through **your own messages** for something worth keeping, and proposes at most three things. It does not look at attached files, results of tools or its own replies for this.

A card then asks **Remember this?** above the message box.

| Button | What it does |
|---|---|
| **Keep** | Keeps the sentence as it stands |
| **Edit** | Lets you change it first. Then press **Keep this** |
| **Discard** | Nothing is kept |

You need not answer at once. Proposals also wait on the **Memory** page, under **Waiting for your answer**, and are counted beside **Settings**.

Two other cards look alike. **Add to this project's notes?** is about the [notes of a project](projects.md#notes), not about you. A card that names a helper is about the notes of that [helper](helpers.md).

What looks like a password, a key or the number of a card or account is not kept. This is a guess from how the text looks and can miss something, so read a proposal before you agree.

### Not being asked

Turn off **Ask me before keeping anything**, and the assistant keeps things by itself. It still asks when the conversation holds text that you did not write, such as an attached file or a web page. Such a text could try to plant something in your memory.

Look at the list now and then if you turn this off.

## How memories are used

A new conversation is given some of them at its start: those that fit your first message, then the newest, as far as there is room for about 1,000 tokens, which is a page or two. The assistant can search for the others.

**Used your memory** below a reply says that memories played a part. Press it to open the list.

A memory you add or change now is for new conversations. One that has begun keeps what it was given.

## Add, find and change

On the **Memory** page:

- **Add a memory** takes one fact or preference of up to 500 characters. One fact in each works best.
- **Search memories** finds one in the list.
- The pencil changes one.
- **From** and the title of a conversation say where it came from, and lead there.

There is room for 2,000 memories. To bring many over from somewhere else, see [Bringing your memories over](import.md).

## Delete

Press the cross beside a memory. **Forget everything** deletes all of them, and all open proposals. Notes of projects and helpers stay.

- **There is no undo for this.** If you may want them back, save them first with **Download as Markdown**. See [Taking your memories with you](import.md#taking-your-memories-with-you).
- **A deleted memory is not used again, but its words may stay in older conversations** that were given it. To remove it there too, delete those conversations.
- **Only an import can be taken back** in one step. See [Taking a list back](import.md#taking-a-list-back).

## Switch it off

| Where | How |
|---|---|
| Everywhere | Turn off **Use memory** on the **Memory** page |
| In one project | Turn off **Use memory in this project** on the page of the project |
| In one conversation | Begin it as [Incognito](first-steps.md#incognito) |
| For what is in a file | Tick **Private** on the file when you attach it. Nothing from that conversation is then proposed |

Switching memory off deletes nothing. What is kept waits until you turn it on again or delete it.

## Earlier chats are something else

Memory holds only the short sentences in the list. Apart from that, the assistant can search your earlier chats when you refer to one, for example with "as we discussed last week". It has a switch of its own on the same page, **Look through earlier chats**.

What it finds becomes part of the chat that looked for it, and stays there also when you delete the chat it came from. [Finding what was said in an earlier chat](chats.md#finding-what-was-said-in-an-earlier-chat) says what is searched, and when you are asked first.
