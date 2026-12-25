# 0036: Shared copies

Date: 2026-12-24

Until now nothing a person made could be shown to anybody else on the server. The spec ruled sharing out. A person can now show a single item or a single chat to others who have an account on the same server, once the administrator allows it.

**A share is a copy, not access.** When something is shared, the server writes what the others will see into a place of its own: rows in the server's tables, and one file in `<data>/shares/<owner>/<share>/copy.json`. A request of somebody the copy is for reads only these. It never opens the owner's tables or folder. Turned down: letting such a request into the owner's space after a check. Then every method that reads something would need that check, and one that forgets it opens everything a person has. With a copy there is no way from one person's request to another person's data, so there is nothing to forget. The price is that a copy shows the moment it was made, and that it takes room a second time. It counts towards the owner's storage.

**Off until the administrator turns it on.** The server's setting `sharing` is `off` at first, and changing it needs the administrator's password. While it is off every request about sharing is refused. What was shared before is kept and works again when it is switched on. The setting has a third value for an address that anyone could open without an account. Nothing gives out such an address: a share for it is refused.

**What a copy holds.** Of a chat: the branch that is shown, what the person and the assistant wrote, with the times, and the newest version of each item. It leaves out attached files, tool calls and their results, reasoning, notices, instructions, memories, sources, other branches, and the names of projects, workspaces and files. Where a file was attached the copy says that one was, and not which. Of an item: title, kind, language and the newest version, without its versions, what was entered in it, or its chat. A copy also says whether its chat held text from the web, or an item of it was written while such text was there, and names no page. Whoever goes on with a copy later can then be treated as somebody who holds such text.

**Limits.** A person shares at most 100 things. A copy is at most 3,000,000 bytes, so that it fits into one message to the browser, with at most 2,000 messages and 50 items. What is larger is refused and not cut, because half a chat would look like all of it.

**For chosen people or for everyone here.** A share is for 1 to 50 chosen accounts or for everyone who has one. It ends after 7, 30 or 90 days, or never. The list of the others gives only names, and only while sharing is on.

**A password is asked about before it is shared.** The person can look at exactly the copy before sharing. Lines in it that look like a password or key are listed, and sharing them needs one more yes. The same is asked when somebody is added later, or when a share begins to follow its source. Switching it on makes a new copy at once.

**A copy that follows is renewed as a whole.** It happens after a change of an item and at the end of a reply, at most every ten seconds. Each line that the last copy did not hold is checked, together with the line before it. If one looks like a password or key, if the copy grew too large, or if the owner's storage is full, the last copy stays, following ends, and the owner's list says why. A line that the owner agreed to before is not asked about again.

**An incognito chat cannot be shared,** and neither can its items. Its texts live only in memory and in a folder that is wiped, and a copy would keep them.

**Only a person in a browser shares.** Creating, changing and withdrawing need a session. An API key cannot do them, so a stolen key shows nothing to anybody. The assistant cannot do them either: the built-in MCP server offers nothing about sharing.

**Withdrawing works at once.** The rows and the folder go together. A share also ends when its item, its chat or its owner's account is deleted, whichever way the chat goes: by itself, with its project or with its job. The share of an item that is kept in the library when its chat is deleted goes on. While the owner's account is disabled, their shares answer like ended ones. Deleting the account of somebody a copy was for removes only their name. Once a day ended shares are removed with their folders, and so are shares whose source is gone and folders without a share, in case the server stopped between two steps.

**Whoever asks for what they may not see gets one answer:** "This is not shared any more." It is the same for a share that was withdrawn, has ended, lost its source, or was never for that person, so nobody learns which shares exist.

**An item of a copy is drawn in the isolated frame, like every item.** The address of the frame is asked again each time it is opened: the share exists and has not ended, sharing is on, the owner's account is in use, and the person it was made for is still in the audience with an account in use. Otherwise it answers 404, also for a page that was open before. A page of somebody else stands under the server's own address, so its script runs only when the viewer asks for it, and only in a browser that can keep the script from sending anything. Otherwise the page is sent with a policy that runs no script at all.

**A kept copy belongs to whoever keeps it.** An item goes into their library. A chat becomes a new one of theirs, with the messages and items up to the last answer. It stays when the share is withdrawn.

**What was copied never counts as written by the person who goes on.** The copied messages stand in the new chat to be read, and a notice behind them marks where they end. The model is not given them as messages. It gets the last of them, at most 8,000 characters, marked as text of somebody else. So an address that only the owner wrote is not opened as one that the visitor typed, on no branch and in no fork, nothing in the messages is remembered about the visitor, and whatever carries words out of the chat names it as something of their own. A chat that held text from the web hands that mark on, so there every call of an MCP server asks. A copied reply cannot be answered again, because the model never had the question. Turned down: giving the model the copied messages as its own history. Text of somebody else would then have the weight of what the person asked for.

**The audit log** says who shared an item or a chat and with how many people, and who withdrew one. It never holds a title.

**Given up.** Somebody who was shown a copy can keep what they saw. Withdrawing does not take that back, and the dialog for sharing says so. A copy can hold a secret that does not look like one.

**Not built with this:** an address for anyone.

**Checked by** `tests/unit/server/isolation.test.ts`, where a share is made for a third person and a second one tries every request on it and on its source.
