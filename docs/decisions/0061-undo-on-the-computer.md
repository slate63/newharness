# 0061: Undo and the list of calls on the computer

Date: 2026-12-25

Before the assistant changes a file in a folder that a person linked from their own computer, the computer keeps what the file held. The person can put it back there, also without the server. This record holds what was settled while that was built.

**Nothing changes that could not be put back.** The old content is written to a store on this computer, then a line that says what is about to change. Both are on the disk before the file is touched. When the content cannot be kept, because the disk is full, the file cannot be read or it is larger than 64 MB, the change does not happen and the assistant is told why. A file that is only moved loses nothing, so it moves also when it is too large to be kept.

**Each linked folder has a store of its own.** It lies in the app's own folder, readable only by the person who uses the computer, and never in a linked folder or around one. Folders never share a content, so one never says anything about another. The limit of 2 GB therefore counts for each folder and not for all together. What is older than 30 days goes too. The oldest goes first, and never what a change that is under way just kept.

**A change is undone where it can be done without a loss.** The rules are the same for one file, one call, the last message and everything:

- Of several changes to one file only the first state and the last one count. If the file is no longer as the assistant left it, somebody else changed it. It is named and stays as it is.
- Names that belong together go back together or not at all. A file that was moved is never at both places or at none. When one of them waits for a yes, the others are named with it and with the reason. One yes is for all of them as they are now.
- Whatever is replaced while something is put back is kept as well. Putting back one call and then its undo gives the newer text again.
- While the folder of a file is away, because somebody renamed it or put a link in its place, nobody knows what became of the file. Then it is named, nothing is made in its place, and it can be put back once the folder is there again. Only a folder that was opened and read tells that a file is gone. What a name holds is looked at twice, and when the looks contradict each other nothing is decided.
- A folder that the assistant made goes only when it is empty and has the number and the time of making that the disk gave it then. A disk gives a number that has become free to the next folder, so the number alone is not enough. A folder that was there before is never removed, also not an empty one. Where numbers change, as on some network disks, or where a disk does not know when a folder was made, the folder stays. Whenever it stays, the answer names it.

**Only the person at the computer can put back a file that somebody else changed.** The answer that names such a file carries a value that stands for the file as it is now. The yes has to give that value back, so it counts for this file in this state and for no other. The protocol has no word for it. A call from the server that has one all the same is refused.

**What the server asks for is all or nothing.** The server can ask for a file as it was before a conversation, or for the folder as it was at a message. It gets one answer for all of it, and could not show which files were left. So when somebody else changed one of the files, none goes back, the names are given, and the person is told that it can be done on the computer. These calls follow the same rules as all other changes. The question shows every file and what happens to it. When files that often hold secrets are among them, or files would be deleted, the question is asked where the rules ask for such files. What was agreed to is compared again right before the work.

**The list of calls holds no contents.** It has the kind of a call, the path and how it ended. It has no command, no text of a file and no words of an error. Texts from the server are cleaned of invisible characters. It keeps 30 days and at most 5,000 calls of all folders. When it cannot be written, work goes on.

**The files of both are lists of lines to which something is only added.** After a sudden end the half line at the end is passed over. A change of which only the beginning was written down is looked up in the files themselves: it was done, or it was not. If the folder is away just then, it is looked up again later.

## What cannot be undone

- What commands change. That comes with their snapshots.
- Times, access lists and other marks of a file beside its content and the rights of its owner, its group and others.
- What was dropped because of its age or of the limit. A file of which only the later states are left is named, and not put back to one from the middle as if that were the first.
- Anything on Windows, because there the assistant changes nothing in a linked folder.
- A file that is over 64 MB by the time it is to be replaced.

## What is given up

- When a folder is renamed and another one of its name takes its place, what the assistant made in the first one is not found. It is named and can be put back once the first one is there again. When such a file had been moved there, its old text can go back to where it was, but only after a yes. When a program removes a folder for good and makes it anew, this is named for 30 days as well.
- An empty folder that the assistant made can stay when it is not certain that it is the same one. It is named once. That is so too when the app ended between making it and writing that down. While folders are swapped without any pause, an empty folder that the assistant made can stay without being named.
- While folders are swapped for others again and again, a file can be named as changed by somebody else although only its folder was. It waits for a yes. A change that failed at such a moment stays open until its folder is there again, and until then the assistant cannot change that file.
- When the app ends in the middle of a write, an unfinished file named `.nh-….tmp` can stay beside the file. The assistant never sees it, and the file itself is whole.
- On a Mac a file is moved in several steps. When the app ends between them, the file lies under such a name, and putting it back takes the kept content. A file over 64 MB has none, so there it has to be renamed by hand.
- Before each change the old content is read and written once more, and the disk is waited for twice. The folders on the way are looked at too: writing a file that lies three folders deep takes 21 calls to the files instead of one. On a network disk that can be felt.
- When somebody deletes a folder for good, the files in it are named each time everything is put back, until 30 days have passed. The server's going back to a message is refused for that long.
- Two linked folders with the same large file keep it twice.
- Going back to a message works only for messages in which the assistant used the folder. For another one the computer says that it kept nothing for it.
- In a folder in which the assistant may only read and plan, the server can put nothing back. The person at the computer can.

It was tried on Linux, macOS 15 and macOS 26 with sudden ends, full disks and folders that were swapped while files were changed. The last version ran all of it on Linux and macOS 15, and on macOS 26 the swapping only.
