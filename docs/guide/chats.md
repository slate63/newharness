# Chats

## A model of your own for new chats

Under the message box of a new chat you choose which model answers and how much it reasons. If you mostly want the same, choose it once in **Settings, General**:

- **Model for new chats.** The list shows every model you may use, and the machine it runs on. *The server's main model* is the one your administrator chose for everyone.
- **Reasoning effort for new chats.** It counts for models that can reason. Until you choose, it is medium.

Both hold for new chats and for new agent work, on every device you sign in on, and for your account only. They also hold for chats that a program starts through the [HTTP API](../api.md) without naming a model. You can still choose another model or effort each time. Conversations that exist already stay as they are, and so do jobs and schedules.

## When that model is not there

A model can be switched off, hidden or removed. New chats then begin with the server's main model. The page says so before you send anything, and names the model and the machine that get your message instead. Your choice is kept, so it counts again once the model is back.

A model program that is only not running at the moment is another matter. Its models stay on the list, and a chat with one of them says that it cannot be reached.

## When the model program answers with another model

Some model programs answer with whatever model they have loaded, also when they are asked for another one. The chat then says "The model program answered with ... instead of ...", once, and the name above the reply is that of the model that answered. A name that is only written a little differently, for example with a tag, a date, a file ending or how far the file was made smaller (`Q4_K_M`), is taken for the same model.

What **Check abilities** in **Settings, Models** found out no longer holds when the model behind a name changes, so its tools and reasoning are shown as *not checked*. Check again to know what the model can do now. If the new model has to be spoken to in another way, it reads the chat again at your next message.
