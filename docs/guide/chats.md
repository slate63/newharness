# Chats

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
