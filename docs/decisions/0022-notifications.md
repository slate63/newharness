# 0022: The server decides who is told

Date: 2026-12-22

Each page used to decide alone whether to show a notification. Three open pages showed three, a page that had a conversation open but hidden kept everybody from hearing of its question, and nobody was told when a reply was ready.

**Pages report, the server decides.** A page says with `presence.set` whether somebody uses it and which conversation it shows. That is held with the connection and never written down. It counts for the connection it came over and for no other. An API key cannot send it, because a program must not be able to keep a person from being told.

**One rule for everything:**

- Nobody is told when a page of the person looks at the conversation.
- Otherwise every page in use shows it itself.
- When no page is in use, each signed-in browser gets one notification, on the page used last. At the same moment `onAway` is called, for ways of telling a person who has no page open.
- What a page showed and nobody looked at for three minutes goes the second way too.
- Looking at the conversation or answering it, on any device, takes it back everywhere with `notification.gone`.

**Which replies count.** One that took at least five seconds, that the person did not stop, and that no API key began. A message from a browser into work that a key began makes it the person's. The server looks two seconds after the end, so that a new reply or somebody turning to it settles the matter. One conversation tells of a reply once in thirty seconds. Questions and cards are told at once, whoever began the work, because a person has to decide. A helper tells nothing: its questions are those of the conversation that asked for it.

**Jobs tell for themselves,** by the same rule and whatever they took, also when they end at their time limit. What a person writes into the conversation of a job that has ended is an ordinary reply.

**What was not read yet is written down.** A conversation is marked when a reply in it ends, whatever it took and whoever began it, and no page looks at the conversation at that moment. Looking at it on any device takes the mark away everywhere; answering its question from elsewhere does not. The mark is kept with the conversation, so it outlasts a restart, and it does not move the conversation in the list. Helpers and the conversations of jobs get none, and a fork begins without it.

**What it says.** The title of the conversation, and a fixed sentence such as "The reply is ready." The beginning of the reply is shown only if the person chose that, since a lock screen can be read by others. A private conversation never gives more than "NewHarness" and a fixed sentence. All of it is plain text of limited length on one line, because a model wrote part of it.

**Notifications to a private address.** The network helper opens one for the purpose `notify` only when it is listed for notifications. An address the administrator listed for models does not count.

**What is given up.** What was told is remembered in memory, for the newest thousand. After a restart of the server nothing that was shown before is told again.

Turned down: leaving the decision to each page, and letting the pages of one browser agree among themselves, which ends at that browser.

Checked by `tests/unit/server/notices.test.ts`, `tests/unit/server/unread.test.ts`, `tests/e2e/unread.spec.ts`, `packages/core/src/notices/texts.test.ts` and `tests/unit/server/purposes.test.ts`. Code: `packages/core/src/notices/`.
