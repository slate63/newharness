# 0047: Work that starts by itself

## What it may do while nobody is there

Added 2026-12-23.

Work can begin at a time, by hand, or because something came in from outside. Nobody may be looking then, and what came in can say anything.

- **The app answers for a person only with no.** Each start says what happens to a question: it waits, or it is refused at once. A refusal tells the model to go on without it and to say so at the end. A question gets the answer to take the simplest meaning. A yes is never given this way: if the code that answers says yes, it is not used, and the card is put. Only the feature for starts may answer, and a second one that tries stops the server from starting.
- **Whoever writes in the conversation is there.** From then on it asks as usual. Only a message from a browser counts. A program with an API key is not the person.
- **A change to the app itself is refused in every such run,** also where questions wait, and also for schedules from before. The person can ask for it once they write there.
- **Memories wait as proposals,** also when approval is off.
- **What came in is an attached file,** `what-started-this.md`. The message is the task alone, because the app treats that as the person's own words. The file counts as private unless whoever began the run said that it is public, such as an entry of a feed. A run that cannot have its file any more fails, and does not do its task without it.
- **Content from outside begins no work that changes files without asking,** until such work has a copy of the workspace. This is checked when a start is saved and again when it begins something.

## Tools that may be used without asking

A person can name MCP tools in a start, with their password.

- **The name stands for that tool of that connection as it was then.** The connection and a fingerprint of the tool are kept with the name. If another connection takes the name, or the MCP server changes the tool, it asks again until the start is saved once more.
- **It holds for the task the person agreed to.** After another message, also one from an API key, a named tool asks. So it does once the conversation holds text from the web, or anything private other than the workspace or project of the start and what the tool's own MCP server answered.
- **Some tools cannot be named:** those of the app's own MCP server, and those that always ask, such as sending a mail. A name does not lift a block or plan mode.
- **The older method for schedules needs the password as well** when the start names tools, because it can change the task and the workspace.

## Work without the network starts none that has it

Work whose commands may reach no host cannot start a job, or agent work at a time, whose commands may. It is refused before a card is shown, also when the person is there, because the card would not say that the limit is lifted. The person can start that work themselves.

Checked by `tests/unit/agents/unattended.test.ts`.
