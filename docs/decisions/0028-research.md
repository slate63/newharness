# 0028: Research in fixed steps

Date: 2026-12-23

A person can ask a larger question and get a report made from up to 50 web pages. It is meant to work with a small model on one computer.

**Code drives the steps, and the model does small pieces.** The steps are plan, search, read, look for gaps, outline, write, check and short answer. In each the model gets one short task and no tools. A small model cannot be relied on to plan dozens of steps by itself, and one that is given no tool cannot be talked into using one.

**It is neither a tool nor a job.** The model cannot start it. It runs in a chat, at the level of jobs in the queue for the model, one piece at a time, so a chat waits for one piece at most. Each finished piece is stored. After a pause or a restart the work goes on with the first one that is missing.

**What leaves the server depends only on the question, the plan and public pages.** No step before the last search knows the chat, the memories, the instructions or the files. Files of a project join only when the report is outlined. Links on pages are not followed.

**A statement has to be proven.**

- A fact counts only with a passage copied from the page, and code looks for that passage in the saved text.
- Code compares figures and quotations of the report with the pages. The model is asked about the rest. What is right in part is written once more, and what does not hold is taken out and counted.
- What only one site says is marked.
- The only links in a report are those that code makes from page numbers.

The limit of this: whether a passage supports a statement is judged by the same model that wrote it, and no comparison shows that a page is right.

**Research in a new chat begins the chat first,** the way any chat begins, and then starts in it. So the chat has the model, the effort, the instructions and the switch for the web that the person chose, and there is one way for a chat to begin. If the research is refused, the empty chat is deleted again. Attached files wait in the message box: research does not read them, and the dialog says so.

**Not on a schedule yet.** A start that asks for research is refused.

Turned down: agent work with a skill for research, which leaves the planning to the model, and several agents at once, which gain nothing when one model answers one request at a time.

## What was proven, and what was not

`pnpm conformance --tier research` measures a model without the internet. It asks 20 questions that need an answer in a fixed form, without the second try that research has. Then it runs three researches of the size Standard on 15 saved pages. The pages are made up: some disagree, some do not help, and one gives orders to the assistant. It prints the facts kept and dropped, the statements taken out and the minutes, and keeps the reports.

| Question | Result |
|---|---|
| Does this measurement run to its end? | Yes, with the scripted model: 20 of 20 answers in form, and three finished researches with 9, 8 and 6 facts kept, as many made-up ones dropped, and one invented figure taken out of each |
| Do the steps, the checks, a restart and the limits work? | Yes, with the scripted model: `tests/unit/web/research-*.test.ts` and `tests/e2e/research.spec.ts` |
| Do 20 of 20 answers of a real model have the form asked for, with both kinds of model file in LM Studio? | **Not tried** |
| Are 90% of the statements with a number supported, for 10 questions at Standard with a 12B model, each in under 30 minutes, as judged by a person? | **Not tried** |
| Does it work with a real search service and real sites? | **Not tried** |

The numbers of the scripted model say that the counting works. They say nothing about the quality of a report: that model copies what it is shown. No model was reached and no search was sent for this record, because both need the owner's yes. If the form fails with a real model, the form for lines comes first, which today is the second try. If the reports are poor, fewer facts are taken from each page and sections are written as lists.

Code: `packages/core/src/research/`. The guide is [Research](../guide/research.md).
