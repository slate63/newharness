# Model programs, mail and calendars

Speaks to programs that others wrote: model programs of six kinds, mail servers, and calendars and contacts over CalDAV and CardDAV.

**Entry points**

- `src/chat.ts` sends a conversation and reads the stream. `src/anthropic.ts` does the same for the Messages format.
- `src/backend.ts` lists models and tests what one can do. `src/context.ts` finds the length of its window.
- `src/repair.ts` mends tool calls that a model wrote badly.
- `src/conformance.ts` holds the checks of the chat tier of `pnpm conformance`.
- `src/voice.ts` is for speech, `src/mail.ts` and `src/dav.ts` for accounts.

**What it may not do**

- Open a connection. It gets a `fetch` or an open stream that leads through the network helper.
- Know about people, conversations or the database.
- Guess the length of a window when the program does not tell it.

More: [Adding a model adapter](../../docs/development/extending.md#a-model-adapter).
