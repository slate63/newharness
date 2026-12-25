# 0058: What the server does with a folder that lies on a person's computer

Date: 2026-12-25

A linked folder stays on the computer. The server has an entry for it among the workspaces and asks the computer for each thing. This record holds what was settled while the server's side was built.

**The computer decides, the server does not ask a second time.** File and command tools show no card of the server for such a folder. What the server alone knows goes along with each call: the mode of the conversation. In plan mode the server still refuses, and sends nothing. A refusal of the computer reaches the model in the computer's words.

**Only the person who added the computer gets to its folders.** They are looked up by a way of their own, `Devices.owned`, which passes over what the table says of sharing. A desktop app that is marked as shared in the table is not shown to others either, and cannot be opened to them.

**An entry is what the computer said last.** It is kept with the workspaces, so lists never wait for a computer. Its id follows from the computer and the folder, so conversations find it again after the folder was unlinked and linked. Who removes the entry does not see it again until the folder is linked anew; the computer is told nothing.

**The text is looked at before it is written.** On the server, a change that breaks a JSON or YAML file is written and put back. On a person's computer that could mean two questions and a moment with a broken file. So the server parses the text first and sends one write. A new JSON file that would not parse is refused too. A new YAML file is written and the model is told, because it can be a template.

The check of YAML had never said no, on the server either: the option that keeps the parser from printing also kept it from failing. It does now, and knows files with several documents.

**What comes from the folder counts as text from outside,** from the first message on and whether or not the folder is trusted. The server cannot tell what the model has read there by a command.

**Commands there reach no host yet.** Hosts are allowed for a workspace on its page, and that is closed for such a folder. Private material of a conversation could otherwise go to an allowed host without a card, since the server asks nothing about a command there. It can be opened once the computer is told to ask in that case.

**A command in the background needs a conversation that may change every file.** The message that starts one has no list of files, so a helper with such a list cannot start any.

**Pictures and downloads are fetched whole,** up to 64 MB, into a file on the server that has no name and is gone when it is closed.

## What is given up

- A computer that is removed and added again is another one. Its folders get new entries, and the old ones say that they are no longer linked.
- In plan mode a person cannot put a file back or go back to a message either, because the call carries the mode of the conversation.
- Files of such a folder cannot be changed by hand in the web page, and nothing can watch them to start work.
