# 0024: The assistant looks through earlier chats when asked about them

Date: 2026-12-23

People refer to what they talked about before: "which heater did we choose?" Memories hold only short facts that the person agreed to keep. The chats themselves are on the server and already have an index for the search in the sidebar, so the assistant can use it.

- **No new tool.** `find` has one more kind, `conversations`, and `read` takes the address it names. Both stand in every conversation, also where they may not be used, so that the beginning of a conversation stays the same and the cache of the model holds. The refusal comes when they are used.
- **Searched by words, not by meaning.** The query can hold a time, such as "last week", which code reads and not the model. No model runs for it, and nothing is worked out ahead for thousands of old messages. A search that finds nothing in the time that was named looks through all times and says so.
- **One rule for searching and reading.** An address can be guessed, so reading asks the same function as searching. A chat in a project finds only chats of that project, and one outside only those in none. Incognito chats, the chats of helpers, and chats with an attachment marked private are never found. Every address that may not be read gets the same answer.
- **It is on from the start.** Everything stays on the person's own server, and it is what people expect. A switch turns it off.
- **A model outside the network needs a yes.** An old chat may have been held with a model at home. The first search or reading in a chat shows a card that names the machine. The yes is kept for that chat and that machine. For a helper the machines of the conversations it works for count as well, because its report goes there. After a no, nothing more is asked while the same message is answered.
- **Marks go along.** When a chat that was found holds text the person did not write, this one does too from then on, and the same for text from the web. Otherwise a page read last month could make the assistant act today. The names of the chats appear on the cards that ask before anything leaves the conversation.
- **A reply names the chats it drew on,** at most five.

**A helper that waits for another's question gives up its place.** Two helpers can search at the same moment, and one card is enough. Without this the one that waits would hold the place that the other needs to go on.

**Turned down.** Vectors for all messages: a small server would work for hours, and again with every other model. A summary of each chat, written ahead: it costs a model run for each chat and leaves out what is asked about later. Searching side-panel items and attachments of earlier chats.

**What is given up.** Something said in other words than the question is not found. The assistant is told to try others.

Checked by `tests/unit/chats/past-chats.test.ts`, `tests/unit/chats/past-chats-quality.test.ts` and `tests/unit/chats/past-chats-tool.test.ts`, with scripted models. How often a real model of about 12 billion parameters looks when it should has not been measured yet.

## Memories from elsewhere

People who come from another assistant have told it much already. They can bring it over as a list.

- **The other assistant writes the list.** The page gives a text to send to it. Reading the export files of each product was turned down: their form changes without notice, and most hold chats and no memories.
- **Reading keeps nothing, and needs no model.** Each line is shown in full with what speaks against it. The click on "Keep" is the consent, so there is no second question for each memory.
- **A list from elsewhere is not trusted.** A planted memory would steer every later chat. Lines that read like instructions are not ticked, those that look like passwords cannot be, and invisible characters are removed. The server checks each line again when it is kept, and a whole list can be taken back.
- **A model splits running text only when asked to.** The page names the machine first. If another model would read the text by the time of the click, it goes nowhere.
- **What the model finds is compared with the text by code.** Every number and name of a fact has to stand in the text, and most of its other words. This leaves out some facts that are right and only said in other words. It cannot notice a "not" that got lost, which is why the facts go into the same list, to be read before they are kept.

Checked by `tests/unit/chats/memory-import.test.ts`, `tests/unit/chats/memory-split.test.ts` and `tests/e2e/memory-import.spec.ts`, with scripted answers. How many facts a real model finds, and how many it makes up, has not been measured yet.
