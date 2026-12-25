# Storage

This page shows where the server keeps what, and the rules for changing it. For what this means for people's privacy, see [Privacy](../privacy.md). For choosing a database and for backups, see [Administration](../administration.md#the-database).

## The places

| Place | In the image | What is in it |
|---|---|---|
| Database | `/database`, or a PostgreSQL server of the administrator | Accounts, conversations, settings, everything that is searched or listed |
| Data folder | `/data` | Files, saved states of workspaces, secrets, keys |
| Workspaces | `/workspaces` | The files that agent work changes, one folder for each person |
| Offered folders | `/offered` | Folders of the machine that an administrator offers. They belong to the machine, not to the server |

The development server uses `.data/dev` for all of them, and an embedded database (PGlite) in place of PostgreSQL.

## The database

### Schemas

| Schema | What is in it |
|---|---|
| `server` | Accounts, sessions, invitations and codes, server settings, the audit log, shared model connections and MCP servers, API keys, offered folders, runners |
| `user_<id>` | Everything of one person: conversations, events, projects, memories, workspaces, jobs, skills, their own settings |
| `incognito_<key>` | An incognito conversation. It is in a separate database in memory, and never on the disk |

A `Database` object from `packages/core/src/storage/database.ts` belongs to one schema, and its statements see only that one. Code in a handler gets the person's own through `space.db`. Nothing builds the name of a schema from a value in a request.

### Writing statements

- Values are given with `?`, never joined into the text.
- Calls are synchronous. A worker thread talks to the database, and the core waits for it. So a statement must be quick: a slow one holds up everybody.
- `transaction` can be nested. The inner one joins the outer one.
- PostgreSQL cannot store the character NUL in a text. It is replaced on the way in.

### Migrations

The tables are made by numbered SQL files in `packages/core/migrations/server` and `packages/core/migrations/user`. When a schema is opened, the files it has not had yet are run in the order of their numbers. Each runs in one transaction and is noted in the table `schema_version`.

To change a table:

1. Add a file with the next free number and a name that says what it does. Never change a file that has been merged: servers that have run it will not run it again.
2. Write it so that it works on a schema full of data. It runs once for each person.
3. Remember that there is no way back. A server refuses to open a database that a newer version has changed, and says so. Going back means restoring a backup.
4. If the change adds something of a person, check that deleting the person, their export and the isolation test still cover it.

There are gaps in the numbers of the user migrations. That is fine. A lower number that arrives later is run too.

### Conversations are lists of events

A conversation is a row with a title and a `head`, and a list of events that only grows. Each event has a `parent_id`. When somebody edits an earlier message, the new one gets the same parent as the old one, and `head` points into the new branch. Nothing is overwritten.

What the model was sent as its instructions is kept in `prefixes`, apart from the events, because the interface does not need it. See [the agent loop](architecture.md#the-agent-loop).

### Ids, versions and hashes

- **Ids** come from `newId()`: 22 characters, of which the first 9 tell the time and the other 13 are random. They sort by age and cannot be guessed. Permission never rests on that.
- **Items that a person makes** have an `id`, a `version` that grows by one with each change, a `hash` of the content (SHA-256) and `updated_at`. Give new tables of this kind the same columns. They make it possible to tell whether two copies are the same and which is newer.
- **Codes** that people type, such as an invitation, are three groups of four characters, without letters that look alike.

Session tokens, codes and API keys are stored only as hashes.

## The data folder

| Path | What is in it |
|---|---|
| `users/<id>/` | One person's files: attached files and items for each conversation, long tool results, saved web pages, saved states of workspaces, their skills and plugins |
| `incognito/<id>/` | The files of an incognito conversation. The folder is emptied at each start |
| `shares/<owner>/<id>/` | Copies of conversations that somebody shares ([record 0036](../decisions/0036-shared-copies.md)) |
| `secrets/<owner>.enc` | Encrypted secrets, one file for each person and one named `server` |
| `keys/master.key` | The key that all others are derived from |
| `runner/` | Only on a runner: its keys and its copies of workspaces |

A path from a person or a model is never joined to a folder by hand. For workspaces and the folders of conversations, go through `Workspace`, which refuses paths and links that lead outside. See [Security model](security-model.md#files).

## Secrets

Passwords of model connections, tokens of MCP servers and similar values never go into the database. They are kept by `FileSecretStore` in `packages/core/src/storage/secrets.ts`:

- `master.key` holds 32 random bytes. It is made at the first start and can be read only by the server's user.
- From it, a key for each owner is derived with HKDF-SHA256.
- Each owner's file is encrypted with AES-256-GCM. The name of the owner is bound into it, so one person's file does not open in another's place.
- A file is replaced as a whole, by renaming a new one over it.

This protects a copy of the secrets folder or of the database alone. It does **not** protect against somebody who has the whole data folder, because the key is in it. [Disk encryption](../administration.md#disk-encryption) is the answer to that.

Passwords of accounts are not secrets in this sense. They are hashed with Argon2id, and nobody can read them back.

A saved secret is never sent back to the interface. A method says only whether there is one.

## Caches

| What | Where | Until when |
|---|---|---|
| The model program's own prompt cache | In the model program | It is kept useful by never changing what was sent before. With llama.cpp it is emptied when another person's turn comes |
| Saved web pages | In the folder of the conversation | The same address is read from there for about an hour |
| The length of a model's window | In memory | Asked again after an hour, or after five minutes if the program did not answer |
| Server settings | In memory | Until they are changed |
| Vectors for meaning search in memories | Beside the memory | Until its text or the model changes |

A cache that holds something of a person belongs in that person's schema or folder. There is no shared one.

## Saved states of workspaces

Before the assistant changes files in a workspace, their state is saved in the person's data folder, so that the person can go back ([record 0032](../decisions/0032-snapshots.md)). Equal contents are stored once. States over 30 days old are forgotten in the daily upkeep, except what something else still needs.

## Limits

The administrator sets how much a person may use. At first that is 50 GB for each person and 5 GB for each workspace. Files, workspaces and the person's part of the database are counted together. Code that writes something large has to ask first whether there is room.

## What a backup sees

A backup is a copy of the database, the data folder and the workspaces **from the same moment**, made with the server stopped. The parts refer to each other: a row names a file, and an encrypted file needs its key. [Backup and restore](../administration.md#backup-and-restore) has the commands.

For a change to the code this means:

- Do not put anything that matters in a fourth place. It would be in nobody's backup.
- The export that a person can make for themselves is for reading. It cannot be loaded back.
