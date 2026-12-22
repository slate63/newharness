# 0006: PostgreSQL, and folders anywhere

The spec kept one SQLite file per person. The owner asked for PostgreSQL instead, inside the container or on a server of their own, chosen by an environment variable, and for data that can be kept on a NAS. SQLite's files are not safe on network storage, so the two wishes go together.

## One database, three ways to run it

| `NH_DATABASE` | What it is | Used for |
|---|---|---|
| `internal` | PostgreSQL 18 from Ubuntu, in the `server` container, on a private socket | The default |
| `external` | A PostgreSQL server the administrator runs, 15 or later | When they have one |
| `embedded` | PGlite: PostgreSQL compiled to run inside the server's own process | Development and tests |

The SQL is the same for all three. It uses no extensions, so any server will do. Tests run on PGlite; the container tests run the same work on the real thing.

## One schema per person

Each person has a schema, `user_<id>`, and the server has one, `server`. A statement names no schema. It runs with a search path that holds only its own, so a forgotten condition cannot reach another person's rows. Deleting a person drops their schema.

## Incognito stays in memory

Incognito conversations promise to be on no disk. A table in PostgreSQL cannot promise that, least of all on another machine. They are in a PGlite engine that only lives in memory. It takes about 400 MB while such a conversation is open, and is ended with the last one.

## The core waits for each answer

The core's database calls are not asynchronous. A thread of its own holds the connection, and the core's thread waits for each answer.

- **Why.** Much of the core reads, decides and writes in one go. With calls that let other work in between, each such place would be a race between two people or two requests. Waiting keeps the behaviour that all existing tests describe.
- **What it costs.** While a statement runs, nothing else in the core does. On the same machine or network a statement takes a fraction of a millisecond. A distant database would slow everyone down, and the administration guide says so.
- **When to look again.** If one server is to serve many people at once, or the database is to be far away.

One connection is used for everything. Because each answer is waited for, hot paths ask little: settings are kept in memory, sending an event to a browser asks nothing, and a large reference file is stored in parts with other work in between.

## Two servers, and lost connections

- A lock in the database keeps a second server out. The server asks an external PostgreSQL to give up on a silent connection after about 40 seconds, so a server that lost power is not locked out by its own past.
- PostgreSQL inside a container cannot see a second one in another container on the same folder, and two would destroy the data. The server therefore holds a file lock on the folder.
- When the connection is lost, it is made again in the background. Whoever asks meanwhile gets an error soon, and the core goes on running. A reply that was being written is lost; a job goes on from its last step.
- A server that falls silent without closing the connection is the worst case, because the core is waiting for its answer. The network helper notices it: with no answer for 5 seconds it tries a second connection, and closes the first if that fails too. The core stands still for about 10 seconds then. Where only the old connection is dead, as after a firewall forgot it, the limit is 70 seconds.
- A statement waits at most 5 seconds for another client's lock, such as a backup's.

Usernames are compared by a key the server makes itself, not by the database's rules for small letters. Otherwise two spellings of one name would each have their own count of wrong passwords.

## The way out

The external database is reached through the network helper, like everything else. Its address is not in the helper's policy, though: the policy is made from settings that are in the database. The helper therefore gets the address from the environment and opens a socket that leads there and nowhere else.

## Search

SQLite's full-text index is replaced by a set of words per text, made by the server itself: small letters, no accents. A search that finds no words looks for the exact characters. Search in reference files ranks by the same BM25 formula as before, with counts from the database.

## What was given up

- **Overwriting deleted text.** SQLite was told to overwrite what was deleted. PostgreSQL frees the space and uses it again later. The privacy statement says so.
- **Copies from before an upgrade.** Each upgrade step is applied whole or not at all, and the guide asks for a backup first.

## Network storage

- Each kind of data has its own folder in the container, and a setting that says where it is. `NH_USER` makes everything run as the owner of those folders.
- `compose.nfs.yaml` lets Docker mount a NAS itself. Its volumes are marked `nocopy`, because Docker otherwise tries to change the folders' owner and a NAS that maps all users to one refuses that.
- Sockets moved from the data folder to the container's memory. Many shares cannot hold them.
- Tested on an NFS 4 server that maps everyone to one user, as common NAS systems do: chats, sandboxed commands with git and links, snapshots, new containers on the same folders, and the internal database.
- PostgreSQL starts only when its folder shows exactly 0700 or 0750. NAS systems with access lists of their own show 0777 whatever is set, so it refused folders it could use. The server now tries to make the folder private. Only where the storage ignores that, `apps/server/open-folder.c` is loaded into PostgreSQL and answers its question about that one folder. The owner must still match, the lock against a second server stays, and the log says that the storage decides who can open the folder.
