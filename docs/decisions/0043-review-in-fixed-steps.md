# 0043: A review in fixed steps

Date: 2026-12-24

People want a second look at what agent work changed. Asking the assistant "review this" gives an open-weight model the whole change at once. It then names few of the mistakes, often points at lines that are not there, and forgets the end of a long change.

**The server leads, the model only answers.** The server cuts the change into pieces of at most 60 changed lines with what surrounds them, and asks the same questions about each, in a request of its own. No answer decides what is asked next. Turned down: a helper of the assistant that reviews with tools, because how much it reads then depends on the model.

**Code checks what can be checked.** A finding quotes its line. When the quote is not within three lines of the place it names, or that place is not near a changed line, the finding is dropped. The model has no way around this, so an invented line never reaches the person.

**A second look can only lower.** Each finding is held against its piece once more, with the question whether it is wrong. "Wrong" sets it aside and "unsure" makes it less serious. This drops some true findings too, so what is set aside is shown folded and not deleted.

**No question can act.** The requests have no tools. Code that says "report nothing" stands in a source like any other text from outside.

**A repair is asked for one finding at a time,** shown as a change, and written only when the person applies it, with the hash of the file it was made from. The passage has to stand exactly once in the file. A file that could be read by its parser before must still be readable afterwards. The proposed text is never written in order to check it. Files that act later by themselves, such as git hooks, are not changed this way.

**A review stays outside the conversation.** It is kept by itself for 90 days, at most 100 for each person. Findings enter the conversation only as comments that the person sends. That keeps the history of the conversation as it is and its window free.

**One at a time for each person, behind the chats.** On one graphics card a full review of a large change would hold up everything else.

**A pull request is read from its host,** at the commit that was the newest then, so the workspace need not stand on it. A branch is held against another from where the two parted, with what is not committed yet. For both, a repair is offered only while the workspace holds exactly the reviewed file.

**Only a person posts.** The dialog shows every word that goes out. A key cannot do it, and neither can the assistant. The review never approves or refuses. If the pull request has new commits, nothing is posted. Before posting, the server looks at what the host has already, so a try that was cut off does not post a remark twice.

**Given up.** Mistakes that show only across several files, apart from up to five places that use a changed name. A finding about code that is missing altogether.

**Not measured yet.** `pnpm conformance --tier agent --only review` plants 30 mistakes and gives 30 clean changes. The aim is 12 found at least, and at most one wrong finding for each clean change. It needs the model of the server it is meant for. If a model does not reach that, reviews should be marked as experimental and offer only the quick kind.

Code: `packages/core/src/review/`, `apps/web/src/reviews/`. Checked by `tests/unit/agents/file-tools.test.ts`, `tests/security/saved-git-hosts.test.ts` and `tests/unit/server/isolation.test.ts`.
