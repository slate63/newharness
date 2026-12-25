# Work that starts by itself

The assistant can begin without you: at a time, when another program calls, or when something is new in a feed, a repository, a mail folder or a workspace. Each such rule is called a start. You find them in the settings under **Jobs**, in the part **Starts**.

- [Making one](#making-one)
- [When it starts](#when-it-starts)
- [What it does](#what-it-does)
- [When nobody is there](#when-nobody-is-there)
- [When another program calls](#when-another-program-calls)
- [What counts as new](#what-counts-as-new)
- [The web and MCP tools](#the-web-and-mcp-tools)
- [Seeing what happened](#seeing-what-happened)

## Making one

1. Press **New**, and give it a name.
2. Choose under **When** what starts it.
3. Choose under **What** what it should do, and write the task. Say what the result should be, because nobody may be there to ask.
4. Press **Save**.

**Run now** tries it at once. The switch turns it off and on without losing anything. Schedules you made before are among the starts and go on as they were.

## When it starts

| When | What it needs |
|---|---|
| **At certain times** | How often, the time and the time zone. |
| **Once** | A day and a time. |
| **When another program calls** | Who calls, and how many runs an hour are allowed. You get an address and a secret. |
| **Something new in a feed** | The address of an RSS, Atom or JSON feed. It is asked every 15 minutes or less often. |
| **Something new in a repository** | The whole address of the repository, and what to watch: commits, pull requests, issues, releases or failed runs. |
| **New mail** | A mail account that you connected under **MCP**, and a folder. It is asked every 5 minutes or less often. You can limit it to a sender or to words in the subject. |
| **Files changed** | A workspace, and which files. It starts once nothing has changed for a while, 30 seconds unless you choose otherwise. |

A time that was missed while the server was off is made up once when it starts again. **Once** is left out when it is more than a day late.

A repository on a [git host](pulls.md) you saved is read with your account, every 5 minutes at the most. Any other is read without an account, so it has to be public, and every 15 minutes at the most. Forgejo and Gitea do not tell of failed runs, so that cannot be chosen for them.

## What it does

- **Agent work** works in a workspace, with files and commands. You choose the permissions, the most steps and the most minutes.
- **Chat** answers in a new chat, which stands among your other chats. It can belong to a project. The ten newest chats of a start stay in the list and older ones are archived, except those you pinned or wrote in.
- **Only tell me** sends you a notification and uses no model.

Research cannot start by itself yet. Press **Research** in a chat instead.

**If the last run still goes**, the new one is left out, or it waits until the last has ended. **Tell me** decides about notifications: each time, only when there is something to say, or only when it failed. With **Give it the answer of the last run** it can compare.

## When nobody is there

**When something needs a yes**, a run either waits for you, or it goes on without that step and says at the end what it left out. For everything that comes from outside, the second is chosen at first. The assistant never says yes in your place.

Once you write in the conversation of a run, it asks you as usual.

What comes from outside can say anything, also "delete all files". So agent work that is started that way can only have the permissions **Ask** and **Plan**. **Auto-run** at certain times is possible, and needs your password.

## When another program calls

After saving, and after your password, you see an address and a secret. **Copy both now: the secret is not shown again.** If you lose it, choose **New secret** in the menu of the start. The old one stops working at once.

| Who calls | What to do there |
|---|---|
| **GitHub** | **Settings**, **Webhooks**, **Add webhook**. The address goes into **Payload URL**, the secret into **Secret**. As **Content type** choose `application/json`. |
| **GitLab** | **Settings**, **Webhooks**, **Add new webhook**. The address goes into **URL**, the secret into **Secret token**. |
| **Forgejo or Gitea** | **Settings**, **Webhooks**, **Add webhook**. The address goes into **Target URL**, the secret into **Secret**. Choose `POST` and `application/json`. |
| **A program that signs as Standard Webhooks** | Enter both where it asks for a webhook. The secret begins with `whsec_`. |
| **A program that sends the secret** | It sends a `POST` request with the secret in a header, as below. |

```
curl -X POST 'http://192.168.1.20:8080/api/start/THE-ADDRESS' \
  -H 'Authorization: Bearer THE-SECRET' \
  -H 'Content-Type: application/json' -d '{"title":"Hello"}'
```

With a header `Idempotency-Key`, a call that is sent twice counts once.

A server at home can be called only from your own network. For a repository on the internet choose **Something new in a repository**: then your server asks there, and nothing has to be opened.

You allow 1 to 60 runs an hour. Calls above that number wait together for the next run, at most 50 of them. One call can bring at most 1 MB.

## What counts as new

The first look only notes how things are and starts nothing. After that, everything that is new at one look begins one run.

**In a workspace that the server keeps, only what you change in NewHarness yourself counts:** files you write, add, rename or delete under **Workspaces**. What the assistant, its commands, git or an MCP server writes there starts nothing. In a [folder you already have](folders.md), what you and other programs write there counts, and what the assistant writes does not.

In a repository that is read with your account, what that account does starts nothing, also a failed run that its own push began. Otherwise the assistant could start itself. Without an account the server does not know which changes are yours, so they count.

At GitLab a commit counts as yours when it has an e-mail address of your GitLab account. If work that watches commits also makes some in the same repository, under another address, it could start itself again and again.

A repository and a mail folder are asked once when you save, so that can take a moment. If the host cannot tell what you want to watch, or the folder does not exist, the form says so.

In a workspace or folder at most 20,000 files are watched.

When a feed cannot be read ten times in a row, or is gone, the start is switched off and you are told.

## The web and MCP tools

**Let it use the web** lets it search and read pages. The form names the service that gets its search words. When mail, files or a repository on a saved git host start it, what starts it is private, and each search needs your yes.

Under **MCP tools it may use unasked** you can name tools that need no yes, with your password. Think about it twice:

- Such a tool can get what is in the workspace or the project of the start.
- When the start comes from outside, anyone who can write there can make the tool run.
- After text from the web, or when something private started the run, the tool still needs your yes. So it does when its MCP server has changed it, until you save the start once more.

## Seeing what happened

Each start shows its next time, if it has one, how its last run ended, and what is wrong with it, if anything. **History** lists the last 100 runs with the time, the result and the reason, and leads to the conversation. What started a run can be read there for 30 days.

After five failed runs in a row the start is switched off, and you are told.

| It says | It means |
|---|---|
| **finished** | It ended, and there was something to say. |
| **nothing to tell** | It ended, and nothing was new. |
| **left out** | The last run was still going, or you cancelled it or switched the start off. |
| **missed** | It was to happen once, and the server was off for too long. |
| **refused** | It was not allowed to begin, such as too many calls in an hour. |
| **failed** | It broke off. The reason stands below. |
