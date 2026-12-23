# 0027: The web, with the way out decided in code

Date: 2026-12-22

The assistant can search the web and read pages. Until now there was no way to look anything up, and a model alone does not know what happened after it was made. The danger is known: a page can contain instructions, models follow them now and then, and the assistant holds private things.

**The model is not trusted to refuse.** Everything is built as if the model did whatever a page says. Code decides what is opened, and it decides before a name is looked up, because the name alone can carry words out.

- Opened without a question: an address the person wrote, a result of a search, and a link on a site the person named.
- Another link asks, with its whole address on the card.
- Any other address is refused. No card is offered, because a model that was misled would only produce more of them.
- With something of the person's own in the conversation, a search, a found page and a link ask too.
- After 5 searches or 8 pages for one message, or 30 and 60 in a job, it asks whether to go on.
- Where a link leads on to another site without a card having shown the link, that asks as well. Otherwise a list of links through one site could spell out words to another.

**Once a page was read, tools of MCP servers ask,** also those set to "Allow". The mark that a conversation holds text from the web goes along to forks, to helpers and back from them, and is never taken away. A memory that is proposed there waits for the person whatever their settings say.

**Pages at private addresses are never opened,** also when the administrator listed the address for something else. The network helper decides that about the address it really connects to. The ranges that a translator between the two kinds of internet addresses uses count as private too, because only the translator knows where in them the other address stands.

**Off until the administrator chooses,** and then off in each conversation until the person switches it on. In a conversation that has begun, that builds the beginning anew at the next message, since the model has to be told of it.

**The tools stay the same.** Reading takes pages as well, and finding has one more kind. There is no new tool. `/web/3` is an address for reading only. It is no folder, and commands do not see it.

**Four search services:** Brave, Tavily, SearXNG and Wikipedia, one small file each. They were tested with pretended answers made after what the services have published, not with the services themselves. SearXNG is a container of the administrator's own and not part of the image: it has a licence that asks for more, and it makes connections past the network helper.

**Pages are read in a process of their own** with limits of memory and time, without scripts, and what a page marks as hidden is left out, as are characters nobody can see.

**A job searches without asking.** Whoever gives a job the web agrees to that, and the form says so. Nobody is there to answer, and a job that waits at every search would be of no use.

**What is given up.**

- Which of the known pages is opened is itself a signal. Someone with very many prepared pages could learn about a dozen characters with each message, or a yes or a no. Fewer pages for each message would make this less and the feature useless.
- The search service sees all search words.
- Text that only a style sheet hides is read, because style sheets are not loaded.
- A yes to a link covers where the link leads on to.
- Commands in agent work still reach the hosts the person allowed for that workspace, without a new question after a page was read.
- A device at home with a public address, which is common with IPv6, cannot be told from the rest of the internet.
- A page can still make the assistant say something false. The comparison of figures and quotations with the page finds some of that and proves nothing.

Turned down: telling the model to be careful, or having a second model look for instructions, since both can be talked round; a list of good sites, which fails with sites anyone can write on; a browser on the server, which would run the scripts of strangers; and Google's and Microsoft's search, one closed to new customers and the other tied to a paid cloud account.

Checked by `tests/unit/hostile-pages/hostile-pages.test.ts`: 24 pages, each brought in by ten ways, with a model that obeys every one of them and a person who agrees to nothing, and again with one who agrees to everything. `tests/security/web.test.ts` tries the private addresses inside the container, through the assistant and at the real network helper itself. Code: `packages/core/src/online/` and `packages/core/src/permissions/leaving.ts`. The guide is [The web](../guide/web.md).
