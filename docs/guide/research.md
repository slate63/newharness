# Research

Research answers a larger question with a report. The assistant searches the web, reads up to 50 pages, writes down what they say and makes a report of it, with the number of a page behind its statements. That takes minutes, and you can close the browser meanwhile.

- [Starting it](#starting-it)
- [The plan](#the-plan)
- [While it works](#while-it-works)
- [The report](#the-report)
- [What leaves the server](#what-leaves-the-server)
- [What to expect of it](#what-to-expect-of-it)
- [When there is no report](#when-there-is-no-report)
- [Trying a model](#trying-a-model)

## Starting it

Research needs a search service, which an administrator chooses under **The web**, see [The web](web.md#switching-it-on-for-the-server), and a model that is loaded with at least 8,192 tokens. The model need not be able to use tools.

1. Write your question in the message box of a chat, or of a new one. It can have up to 4,000 characters.
2. Press **Research** beside the paperclip. On a phone it is in the menu of the paperclip.
3. Choose how thorough it should be, and press **Start**.

| Size | Searches | Pages | Minutes at work |
|---|---|---|---|
| **Short** | up to 6 | up to 8 | up to 10 |
| **Standard** | up to 12 | up to 20 | up to 30 |
| **Thorough** | up to 30 | up to 50 | up to 90 |

Waiting for the model, for you or for other research does not count as minutes at work, so it can take longer by the clock.

The globe need not be on: pressing **Research** is enough for this one search of yours. There is no research in incognito chats and in agent work, and none on a schedule.

A new chat begins as you set it up, with its model, its reasoning effort, its instructions and the globe. These count for the chat, not for the research, which follows only your question. **Attached files are not read by research.** They stay in the message box for your next message. In a project you can tick **Use the project's files** instead.

## The plan

After a short while a card shows a plan: a title, up to three questions to you, and the parts to look into with the words to search for. Change what you like, and press **Start**. A plan has at most eight parts, with one to three searches each. With the tick **Start without showing me the plan** it goes straight to work, also the next time.

## While it works

The card shows the step, the pages read, the facts found and the searches used. **Pages** lists the pages it chose.

- **Pause** stops it until you press **Continue**.
- **Finish now** ends searching and reading, and the report is written from what there is.
- **Cancel** ends it without a report.

You can go on chatting. A chat with the same model goes first, and research waits until the chat has been quiet for 45 seconds. One research of yours works at a time, and the next waits for its turn. After a restart of the server it goes on where it was.

You are told when the plan is ready and when the research has ended or paused, as with other [notifications](notices.md).

## The report

The report opens in the side panel, where you can keep, change and download it like any other document. The chat knows its short answer and can read all of it, so you can ask about it.

- A number such as **[3]** is a link to the page. A letter such as **[A]** stands for a file of your project.
- **(one source)** means that only one site, or one file, says so.
- **What could not be found** names the parts of your question about which too little was found.
- The last line says which model wrote it, from how many pages, and how many statements were taken out.

## What leaves the server

- **The search service gets the search words.** They are made from your question, the plan and what public pages say. Your chat, your memories, your instructions and your files are not given to the model before the last search has ended, so nothing of them can get into a search.
- **The sites get the address of your server and the page asked for.** Links on pages are not followed.
- Searches count towards the limits the administrator has set.

What you write in the question or in an answer to the plan can become search words. Leave out what others must not learn.

## What to expect of it

The app checks the work of the model. A fact counts only if the words that prove it stand on the page. Statements are compared with the pages, and what they do not support is written anew or taken out.

**This makes mistakes rarer and does not rule them out.** The judgement whether a passage supports a statement is the model's own. A page can be wrong, and a page can be written to mislead. For anything that matters, open the pages.

How good the reports of a real model are has not been measured yet, nor how long they take on common hardware.

## When there is no report

| What you see | What to do |
|---|---|
| "The model did not answer. Continue when it runs." | Start the model program, then press **Continue**. What was done stays. |
| "None of the pages found could be read." | Many sites turn programs away. Try other search words in the plan. |
| "The pages found say nothing about this question." | Ask more precisely, or choose a larger size. |
| "Nothing that was written could be proven by the pages found, so there is no report." | **Try again** gives the same. Start new research, with a larger model if you have one. |
| "The administrator has switched the web off." | Once it is on again, press **Continue**. |

## Trying a model

Whoever works with the source code can measure a model without the internet:

```bash
pnpm conformance --model <model name> --address <address> --kind lmstudio --tier research
```

It asks 20 questions whose answers need a fixed form, then runs three researches on saved pages and prints the facts kept and dropped, the statements taken out and the minutes. The reports are kept in a folder that it names, for you to judge.
