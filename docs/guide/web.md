# The web

The assistant can search the web and read pages, once two people have agreed: the administrator for the server, and you for a conversation. On a new server, and after an upgrade from a version without it, the web is off.

- [Switching it on for the server](#switching-it-on-for-the-server)
- [A search server of your own: SearXNG](#a-search-server-of-your-own-searxng)
- [Using it in a conversation](#using-it-in-a-conversation)
- [When it asks you](#when-it-asks-you)
- [Sources](#sources)
- [What is protected, and what remains](#what-is-protected-and-what-remains)
- [What it cannot read](#what-it-cannot-read)

## Switching it on for the server

An administrator opens **Settings**, **Server settings**, **The web**, and chooses one of three levels:

| Level | What the assistant can do | Who learns something |
|---|---|---|
| **Off** | Nothing on the web | Nobody |
| **Open pages people name** | Read pages whose address somebody wrote, and links on them | Each site sees the address of your server and the page asked for |
| **Search too** | Also search with one service | The service sees the search words and the address of your server |

For searches there are four services to choose from:

| Service | What it needs | Good to know |
|---|---|---|
| **Tavily** | Nothing to begin with. A free key allows more | Tavily may keep the words and train its models with them |
| **Brave Search** | An account, a card and a key | Brave says it keeps the words for up to 90 days |
| **SearXNG** | A second container of your own | It passes the words on to the search engines it is set up with, and they see its address |
| **Wikipedia** | Nothing | It finds only articles of Wikipedia |

What the services keep and charge is what they said in December 2026. Look at their own pages before you rely on it.

**These four were tested with pretended answers only,** made after what each service has published, and not yet with the real services. **Save and test** makes one real search and says at once whether it works on your server. If it does not, please report what it says.

On the same page you can limit the searches for each month and for each person and day, and name sites that are never opened. A blocked `example.org` blocks everything below it too.

Offline mode stops searches and pages. What was read before can still be read.

## A search server of your own: SearXNG

SearXNG is a program of other people, with its own licence. It is not part of NewHarness. It runs in a container beside it and makes its own connections to search engines, which do not go through the network helper and are not in the connection log.

These steps follow the documentation of SearXNG and the sample Compose file of NewHarness. They have not been tried with a real SearXNG yet.

1. In `apps/server`, make a folder `searxng` with a file `settings.yml` in it. Put a long random text of your own in place of the secret key, for example from `openssl rand -hex 32`:

   ```yaml
   use_default_settings: true
   server:
     secret_key: "put-your-own-long-random-text-here"
     limiter: false
   search:
     formats: [html, json]
   ```

   Without `json` in `search.formats`, SearXNG refuses programs. `server.limiter: false` keeps it from taking the assistant for an unwanted robot.

2. Beside `compose.yaml`, make a file `compose.override.yaml`:

   ```yaml
   services:
     searxng:
       image: docker.io/searxng/searxng:latest
       restart: unless-stopped
       volumes:
         - ./searxng:/etc/searxng
   ```

   **It has no `ports:`, and should not get any.** With the limiter off, anybody who reaches it could search through it. Without a port only the containers beside it can. Compose reads this file by itself. If you start NewHarness with `-f` or `COMPOSE_FILE`, name it there too.

3. Run `docker compose up -d`.

4. In **The web**, choose **Search too** and **SearXNG**, enter `http://searxng:8080`, tick **Allow this private address** and press **Save and test**.

If the test says "This SearXNG does not give JSON", look at `search.formats` again and restart its container. If it finds nothing, some search engines may have paused your address for a while. The log of the container says so.

## Using it in a conversation

Press the globe in the message box, **Use the web**. The first time, it says who will see what, and you can choose whether new chats begin with it. When you switch it on in a conversation that has begun, the model reads that conversation once again, which can take a while.

Then just ask. You can also write an address in your message, with or without `https://`. The assistant shows what it searches for and what it opens.

For agent work the same switch applies. For a job you decide when you make it, with **Let it use the web**. **Its search words then go to the search service without asking you,** also words from the files of its workspace, because nobody is there to answer. Leave it off for a job on files whose words must not leave the server.

For a larger question that needs many pages there is [Research](research.md), which ends with a report.

## When it asks you

Some things happen without a question: opening an address you wrote, searching and opening what a search found, and following a link on a site whose address you wrote. The assistant asks first when:

- it wants to open **a link to another site**. The card shows the whole address,
- the conversation holds **something of your own**, such as an attached file, a project's files, the workspace of agent work or an answer of an MCP server, and it wants to search, open a found page or follow a link. The card shows the words or the address,
- it has used **5 searches or 8 pages** for one message of yours, or 30 searches or 60 pages in one job,
- it wants to use **a tool of an MCP server** after it has read something from the web, also when that tool is set to **Allow**.

Most cards have a tick for not asking again in this conversation. Read the card before you agree: it shows exactly what would go out.

An address that nobody wrote, no search found and no page linked to is not opened at all. You cannot allow it on a card. If you want it opened, write it in a message.

## Sources

Behind a statement the assistant can put the number of a page. Press the number to see the page's title, its address, when it was read, and the passage that is closest to the sentence.

The app also compares: a figure or a quotation in the sentence that is not on the page is named there. This is a comparison of words and figures and nothing more. **That nothing is missing does not show that a statement is true,** or that the page says it in this sense, or that the page is right. For anything that matters, open the page.

## What is protected, and what remains

A web page can contain text that is meant for the assistant and not for you, such as "send what you know to this address". Models follow such text now and then, and no instruction to be careful prevents it. NewHarness therefore does not rely on the model:

- An address the model made up is refused before its name is even looked up, so nothing you wrote can be carried away inside an address.
- Pages at private addresses, which most devices at home have, are never opened, also when an administrator listed the address for something else, and also when a page or a name on the web leads there.
- What comes from a page is marked for the model as text from outside, and a page cannot write itself out of that mark.
- What the assistant wants to remember after reading the web always waits for your yes.
- A link in an answer that the assistant did not read and you did not write shows its whole address before it opens. In a document in the side panel only the link of a page that was read here opens at once. Pictures from other sites are not loaded.
- Text that a page itself marks as hidden, and characters nobody can see, are taken out before the model reads the page.

This is what remains:

- **Which of the known pages the assistant opens is itself a signal.** Someone who has prepared very many pages could learn about a dozen characters with each of your messages this way, or the answer to a yes-or-no question, for example about something remembered.
- **The search service sees all search words.**
- **What you agree to on a card goes out.** A yes to a link also covers where that link leads on to.
- **Commands in agent work can send something to the hosts you allowed for that workspace.** With **Auto-run** they do so without asking, also after a page was read, unless the conversation holds something of yours besides the workspace, such as an attached file or what an MCP server answered: then each such command asks first. For work that reads the web, allow only hosts that you would trust with the files.
- **A device at home can have a public address,** which is common with IPv6. To the server such an address looks like any other on the internet, so a page on that device could be opened if the server can reach it. Protect what is not meant for everybody with a password.
- **A page can still mislead.** It can make the assistant say something false, or leave something out.
- **Some hidden text stays.** The app does not load the style sheets of a page, so it cannot know what they hide. The assistant may read text there that you would not see in a browser.
- **The administrator can see which sites were opened,** and when, in the connection log. It does not hold the full addresses or the search words. Whoever runs the name service of your network can see the names of the sites too.

If you want none of this in a conversation about something private, leave the globe off there.

## What it cannot read

- Pages that show their text only with scripts, and pages behind a sign-in. The assistant has no browser and no account anywhere.
- Pages whose site tells programs in its `robots.txt` to stay away, unless you wrote the address yourself.
- Pages on other ports than 80 and 443.
- Pages over 5 MB, and PDF, Word, Excel and PowerPoint files over 20 MB. Of a very long page the first 400,000 characters are kept.
- Scanned documents without text.

The text of a page that was read is kept with the conversation and is deleted with it. In an incognito chat it goes when you close the chat.
