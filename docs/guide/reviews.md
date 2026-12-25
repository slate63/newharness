# Reviews

Let the model look for mistakes in what agent work changed. It is asked about one small piece of the change at a time, because an open-weight model that gets everything at once finds much less and invents more.

## Start one

- In agent work, open **Changes** and press **Review**.
- On the page of a pull request press **Review**. Its files are read from the git host, so the workspace can stand on another branch.
- In the **Git** part of a workspace press **Review this branch**, and choose the branch to hold it against. What is not committed yet is reviewed too.
- Or write `/review` in the message box. Words behind it say what to look for especially: `/review look at the totals`. With such words a quick review starts at once. In the dialog the same goes into **Look especially for**, at most 500 characters.

You choose how thorough it is. **Quick** asks one question for each piece: which lines give a wrong result. **Full** also asks what breaks the code that uses these lines, and what lets somebody do or see what they should not. It takes about three times as long.

A review reads at most 3,000 changed lines. Of a larger change you choose the files that matter. Lock files, generated files, minified files, deleted files and files without text are left out and named.

One review runs at a time, others wait. Chats go before it, so it can take long on a slow machine. You can close the browser.

## What it finds

The server checks each finding by itself: the line the model quotes has to be there, and it has to be a changed line or close to one. Then the model is asked again whether the finding is wrong. What it doubts lies under **Set aside**, where you can bring it back. At most 20 findings are shown at first, the most serious ones. The others are set aside too.

The model of the conversation does the review, or the main model where there is no conversation. **Not reviewed** lists pieces about which it gave no usable answer, or that were too long.

For each finding you can

- **Show** the file at that line.
- **Propose a change**. The model writes a repair for this one finding. You see it first. **Apply** writes it into the file, and you can undo it in **Files** like any other change of yours. A repair that does not fit the file, or that would break a file that was whole, is not offered.
- **Send to the agent**. The finding waits above the message box as a comment and goes with your next message.
- **Dismiss** it.

With several findings, one button sends all of them to the agent.

A change to a finding about a pull request or a branch needs the workspace to hold the reviewed files. Check out the pull request, or switch to the branch, first.

"Found nothing" is no proof that there is nothing. A small model misses many mistakes.

## Post it

**Post to the pull request** is there when a pull request was reviewed. You see every remark first and choose which ones go. They arrive as one review in your name that neither approves nor refuses. On GitLab each remark goes by itself, because it knows no such review. Everybody who can see the pull request can read them. A program with an API key cannot post.

If somebody added commits meanwhile, nothing is posted: review again first. What was posted once is not posted again.

## Stop and go on

**Stop** keeps what was found. **Go on** asks about the pieces that are left. The same button is there when the model did not answer and after the server was started again.

When a file changed after it was reviewed, its findings say so.

## What is kept

Reviews are kept for 90 days, at most 100. They do not enter the conversation, so the assistant knows nothing of them until you send it a finding. A review cannot start from an incognito conversation.
