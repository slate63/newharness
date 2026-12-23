# 0025: Another model from the next message on

Date: 2026-12-23

A conversation used to keep the model it began with. The only way to another one was to ask for a reply again, which began a branch. Now the person chooses another model beside the message box at any time.

- **The choice waits for the next message.** It is stored with the conversation as `nextModel` and changes nothing else, so it can be taken back. A reply that is being written, its tools and its helpers finish with the model that began it, because the next model would otherwise inherit half a step.
- **The history is only added to.** The change is one new beginning with the reason `model`. The chosen model reads the conversation again once, and from then on its own cache holds. The page says about how much that is, and on which machine, before anything is sent there.
- **When the conversation is too long for the chosen model, the old one writes the summary.** Only it can hold everything, and it has the conversation in its cache. The summary and the new model come in one beginning. If the old one does not answer within five seconds or its summary fails, the chosen one makes room by itself, as far as it can read.
- **With auto-compact off nothing is summarised behind the person's back.** A conversation that fills more than 95% of the new window is refused in words that name the two ways out, and the choice stays open.
- **The two models are never asked at the same time.** Many home computers hold one model at once.
- **The event, the model and the choice are written together.** After a crash the conversation is either as it was, with the choice open, or completely changed over. Pages are told only afterwards.
- **What is shown is what answers.** Editing an earlier message, "Answer again" and going back to an earlier point keep the model that was shown until then, also where another one was in force. An edit that is refused puts everything back.
- **"Answer again with another model" is the same change,** so there is one set of rules.
- **Pictures go by the model that answers.** One that cannot see is told their names, and one that can gets them again. What one program refused says nothing about another.
- **A job counts for the machine of the model that would answer.** At work, with a choice open, it holds a place on both machines.

**Turned down.** A copy of the conversation for each model, which fills the list. Changing at once between two steps. Letting the new model summarise first, because it would lose the oldest part exactly when the window shrinks.

**What is given up.** The first answer after a change is slow: the whole conversation is read again, and a program that holds one model at a time has to load the other.

The app's own MCP server does not offer the change. A helper keeps the model it was given.

Checked by `tests/unit/chats/change-model.test.ts` and `tests/unit/chats/change-model-server.test.ts`, with scripted models. It has not been tried with real programs yet.
