# 0066: Waiting for a busy model

Date: 2026-12-25

A model program or hosted service can say that it is busy instead of answering. That ended the reply with an error, and the person had to press retry. The owner asked that the server keeps trying until it gets an answer.

**What counts as busy.** Status 408, 429, 503, 504 and 529, and the same said in the stream before anything of the reply has come. Two kinds of 429 end the reply as before, because waiting does not help: `insufficient_quota` (no credit left) and a single request that is larger than the limit. A 429 about tokens in a minute is no longer taken for a conversation that is too long.

**How long.** Without end, until it answers or the person presses Stop. The wait is what `Retry-After` says, from 1 second to 5 minutes. Without it the waits are 1, 2, 4, 8, 15 and then always 30 seconds.

**Meanwhile** the conversation shows "Waiting for the model to be free", and its place in our own queue goes to others. The connection is looked up again before each try, so one that was changed or removed counts at once.

**Where.** Replies in chats, agent work, helpers and jobs, and the summaries of a conversation. Titles, memory reviews and other small requests are not repeated. Research keeps its own waits and pauses.

**Not covered.** A program that cannot be reached, or that breaks off in the middle of a reply, still ends the reply with an error and a retry button.

**Checked by** `tests/unit/chats/engine.test.ts`.
