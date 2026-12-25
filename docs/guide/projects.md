# Projects

A project keeps everything about one subject together: conversations, instructions, notes and files. What you write there once is given to every conversation in it.

Projects are yours alone. Other people on the server do not see them, and a project cannot be shared.

## Make a project

1. Press **+** beside **Projects** in the menu at the side.
2. Enter a **Name**.
3. Press **Create project**.

The page of the project opens. Fill in what you need. **Instructions** and **Notes** are kept only once you press **Save** below them.

To begin a conversation, press **New chat in this project**, or **Agent** for [agent work](agents.md). You can also choose the project below the message box of any new conversation.

## Instructions

Write here what holds for all work in this project, for example "This is for a newsletter. Write in short, friendly sentences."

They are given to the model at the start of every conversation in the project, after your general instructions. They can have up to 20,000 characters. Shorter is better: they take room in every conversation, and a model follows a few clear sentences more reliably than many.

When you change them, a conversation that has begun gets the new ones with your next message. The model then reads that conversation again once, which can take a while.

## Notes

Notes are for what the project should remember: decisions, names, what is still open. You write them in Markdown, and **Preview** shows how they look.

The assistant can propose something for them. A card then asks **Add to this project's notes?**, and nothing is added before you agree, unless you turned off asking under [Memory](memory.md#when-you-are-asked).

**Only the beginning reaches the model.** The notes can have 100,000 characters, but a conversation is given only about the first 3,400. Put what matters most at the top, and longer texts in a reference file.

If something was added while you were writing, the page tells you. Look at the text before you save, so that nothing is overwritten.

## Reference files

Reference files are what the assistant should be able to look things up in, such as a manual, minutes or a price list. Press **Add files**, or drop them on the page. Each can have up to 100 MB. A file with the same name replaces the old one.

| Kind | What happens |
|---|---|
| Text, Word, Excel, PowerPoint, PDF | The text is read, and the page says about how many tokens it has |
| Pictures | Cannot be searched. Attach a picture to a message instead |
| Scanned PDFs and other kinds | Marked **Cannot be read**. You can still download them |

A token is a piece of a word. Models measure text in them.

### Small sets are read whole, large ones are searched

- **Together less than a quarter of what the model can hold:** every new conversation gets all of the text at the start.
- **More than that:** the model gets a list of the files, and searches them when it needs something. A search brings back a few passages, not whole files.

This makes a difference to your questions. In a large set, "What does the contract say about notice?" works well. "Summarise everything" or "How often is this mentioned?" does not, because the model sees only the passages it found. For that, attach the one file to a message, or use agent work.

The search looks for words. If the administrator has set up a model for it, it also finds passages with a similar meaning.

A reply names the files it used under **Sources**. That a file is named does not prove that the reply is right.

When you add a file, conversations of the last 7 days are told of it and can search it, unless they are working at that moment. Older ones may not notice it, so begin a new one.

Reference files count towards your storage. Removing one deletes it from the server, and this cannot be undone. A file made in a chat can be kept in a project too. See [Files made in a chat](files.md#files-made-in-a-chat).

## More on the page of a project

- **Workspace for agent work** is chosen for you when you begin agent work in this project. You can still take another.
- **Project skills** can be used only here. They come before your own skills with the same name. See [Skills](skills.md).
- **Use memory in this project** can be turned off, for example for work about somebody else. Nothing remembered about you is then used here, and nothing new is proposed.

## Move a conversation

1. Open the menu of the conversation, at the end of its row.
2. Choose **Move to a project**, or **Change project** if it is in one.
3. Choose the project, or **No project** to take it out.
4. Press **Move**.

What the conversation has read already stays in it, also when you take it out of a project. If that matters, begin a new one.

When the assistant searches your earlier chats, it stays inside the project: from a chat in a project it finds only chats of that project. From a chat outside, it finds none that are in a project.

## Delete a project

Press **Delete project** on its page. Its instructions, notes, reference files and skills are deleted from the server, together with helpers and hooks that belong only to it. **This cannot be undone.** Download the files you want to keep first.

You choose what happens to its conversations:

- **Keep them, outside any project** is chosen at first.
- **Delete them too** deletes them. You can keep the documents and pages made in them in the [library](items.md#the-library).

A workspace that was chosen for the project stays, with its files.

To put a project aside without losing it, archive its conversations instead.
