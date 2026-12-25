# Chats

This guide is about models, earlier chats and what a reply took. How to begin, attach files, change a message and chat incognito is in [First steps](first-steps.md). Everything you can type with `/` and `@` is in [Commands and keys](../reference/commands-and-keys.md).

## A model of your own for new chats

Under the message box of a new chat you choose which model answers and how much it reasons. If you mostly want the same, choose it once in **Settings, General**:

- **Model for new chats.** The list shows every model you may use, and the machine it runs on. *The server's main model* is the one your administrator chose for everyone.
- **Reasoning effort for new chats.** It counts for models that can reason. Until you choose, it is medium.

Both hold for new chats and for new agent work, on every device you sign in on, and for your account only. They also hold for chats that a program starts through the [HTTP API](../api.md) without naming a model. You can still choose another model or effort each time. Conversations that exist already stay as they are, and so do jobs and schedules.

## When that model is not there

A model can be switched off, hidden or removed. New chats then begin with the server's main model. The page says so before you send anything, and names the model and the machine that get your message instead. Your choice is kept, so it counts again once the model is back.

A model program that is only not running at the moment is another matter. Its models stay on the list, and a chat with one of them says that it cannot be reached.

## Another model in the middle of a chat

The name beside the message box is a menu, also in a chat that has begun. In agent work on a phone it is a small sign in place of the name. Choose another model there, and it answers **from your next message on**. A reply that is being written is finished by the model that began it.

Until you send that message, a line above the message box says who answers next and, when the model runs elsewhere, on which machine. That machine then gets the whole chat. **Undo** takes the choice back. The line also says:

- **about how much the new model reads.** It has to read the chat again once, so its first answer takes longer. A program that holds only one model at a time has to load the other one first as well.
- **whether a summary is written first.** That happens when the chat is longer than the new model can take. The model that has answered so far writes it, because it knows the whole chat. If it cannot be reached, the new one summarises the part that fits.
- **how many pictures it is not shown,** when it cannot see. They stay in the chat, and a model that can see gets them again.

If you switched auto-compact off, nothing is summarised by itself. A chat that is too long for the new model is then refused, and you can compact it or choose another model.

**Answer again with another model** under a reply does the same, for a new version of that reply.

## When the model program answers with another model

Some model programs answer with whatever model they have loaded, also when they are asked for another one. The chat then says "The model program answered with ... instead of ...", once, and the name above the reply is that of the model that answered. A name that is only written a little differently, for example with a tag, a date, a file ending or how far the file was made smaller (`Q4_K_M`), is taken for the same model.

What **Check abilities** in **Settings, Models** found out no longer holds when the model behind a name changes, so its tools and reasoning are shown as *not checked*. Check again to know what the model can do now. If the new model has to be spoken to in another way, it reads the chat again at your next message.

## What a reply took

Under each finished reply stands how many tokens went to the model, how many it wrote and how long it all took, such as *2,140 in · 310 out · 12 s*. Click it for the rest:

- **Requests to the model.** A reply that uses tools asks the model again after each step. Each request sends the conversation again, so its tokens count each time.
- **Tokens in**, and how many of them the model program still had **from cache**, and **tokens out**, with the speed.
- **Waiting for the model.** The model was busy with something else. How many requests it gets at once is set on its connection, under *Requests at once*.
- **Until the first word.** The model was reading. This is long when it has to read the whole conversation again.
- **Writing**, and the time for **tools and waiting for you**.

The server measures the times itself, for every kind of connection. The tokens come from the model program; if it does not count them, they are left out. Replies from before this was added show only what was recorded then. **Performance**, at the top of a chat, lists every request by itself, and all of them together.

## Writing while it answers

You need not wait for the end of a reply. The box then says "Add to the work under way". What you send waits until the step under way is done, and then the assistant reads it. Until then **Take back** puts it into the box again.

To ask something else without disturbing the work, rest on the send button and choose **Send in a forked session**. It goes on in a copy of the chat, and this one stays as it is.

## Several steps, and several helpers

- `/goal` and a condition keeps the assistant working until the condition is met, such as `/goal every question in the list has an answer with a source`. A line above the message box shows the goal, and **Clear** takes it away. A goal can be set once the chat has begun. The model judges by itself whether it is reached, and it can be wrong. If it is asked twice in a row and no tool has worked in between, the work pauses. In a chat that happens soon, because many replies use no tool.
- `/swarm` and a task has several [helpers](helpers.md) look into parts of it. In a chat they only read and look things up.

Both work the same way in [agent work](agents.md), where helpers can also change files.

## Finding what was said in an earlier chat

Ask as you would ask a person: "Which heater did we choose for the greenhouse?" or "What did we talk about last week?" The assistant then searches your earlier chats and reads on where it has to. The step shows which chats it found, and below the reply stands **From earlier chats**. Each name is a link that opens the chat at the right message and marks it for a moment. A result of the search in the menu opens at its message too.

- **It searches by words,** not by meaning. If it finds nothing, name a word that was used then. Times such as *last week*, *3 months ago* or *2026-11* limit the search. These work in English, or as numbers.
- **What it searches:** the titles, your messages and the answers, also of archived chats, jobs and agent work. It does not search attachments or the side panel.
- **Projects stay apart.** In a project it finds only the chats of that project, and elsewhere only those in no project.
- **It never finds** incognito chats and chats with an attachment marked private. From an incognito chat it searches nothing.
- **When the model runs outside your network,** a card asks first, because what is found is sent there. You are asked once in each chat, and again if another machine answers.
- **To switch it off,** open **Settings, Memory** and turn off **Look through earlier chats**.
- **One search gives up to five chats,** or eight when you only ask about a time.

### Giving it a chat yourself

Type `@` and the beginning of a word of the title, and choose the chat. Its name stands in your message as a link. Before the assistant answers it is given the beginning of that chat and its newest messages, as much as fits in a twentieth of what the model can take. You can link up to three chats in one message. This also works with models that cannot search by themselves, and when **Look through earlier chats** is off.

When a model of the chat runs outside your network and you have not yet agreed that earlier chats go there, it is only told which chat you mean, and a card asks you before it reads it. A chat with an attachment marked private is not given to it, and the page says so.

### Links to a message

If a link leads to a message that is in another version of the chat, because you edited a message or asked for another answer, the page says so and offers to show it.

## Back on a phone

On a narrow screen the Back button or gesture of your phone first closes what lies over the chat: a dialog, then the side panel, then the menu. Only when nothing is open does it leave the chat. If you have written something in a dialog, it asks before it closes.

A message you are writing stays in its chat when you go elsewhere, until you reload the page.

When you come back to NewHarness from another app, it connects again by itself within a few seconds.
