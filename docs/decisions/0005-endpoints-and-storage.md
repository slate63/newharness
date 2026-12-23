# 0005: Endpoints, and what is kept on disk

*The built-in runtime named here was removed later; see [0013](0013-no-built-in-engine.md). What this record says about connections, shared models, storage and snapshots still holds.*

## No NVIDIA image

The spec planned a second image that ran models on an NVIDIA card. The owner dropped it. Models run in a program of their own, and the server connects to it, so the server's image does not need a graphics card's libraries. There is one image. Its built-in runtime uses the processor and suits small models.

## Two formats, any address

A connection speaks one of two formats: OpenAI-style `/chat/completions` or Anthropic-style `/messages`. The address is whatever the person enters, normally a local model program. Neither format means the company's own service.

Every kind but the built-in runtime takes custom settings: the API path, model names, the window, extra request fields and extra headers. Extra fields cannot replace what the server decides itself, such as the messages and tools. Header values are secrets and are never sent back to the browser. A saved key and saved headers belong to the address they were entered for, and are deleted when it changes.

**What local servers were seen to do with the Anthropic-style format.** Shapes were taken from real streams of llama.cpp, LM Studio and Ollama.

- LM Studio counts cached tokens inside `input_tokens`; the format says they are left out. An answer that can be read only one way settles it for that endpoint. Until then the server takes whichever reading is closer to the length of the request, using what an answer without any cache showed about the model.
- llama.cpp does not act on `thinking: disabled`. Its own switch, `chat_template_kwargs`, is sent as well.
- The programs tested ignore the format's own option for JSON output, so the model is asked in words.
- Programs differ in which optional parts they accept: that switch, thinking, replayed thinking and sampling. A part that a program refuses is left out for that connection and model from then on, until the server restarts. Nothing is learned from a field somebody added by hand.
- Some give a tool call's arguments whole at the start instead of in pieces, and some ignore `stream` and answer in one piece. Both are read.

## Saved prompt states

*Removed with the built-in runtime, the only thing that used them.*

Before a model answers, it reads the whole conversation. What it has read can be saved and put back, so returning to a conversation does not mean reading it again.

| Where | Prompt | First read | On return |
|---|---|---|---|
| CPU image | 3,000 tokens | 45 s | 1 s |
| The owner's Mac | 15,000 tokens | 18 to 20 s | 0.4 s |

- **Only for the built-in runtime.** An outside llama.cpp server can save states but not delete them (record 0001).
- **On disk, in the person's own folder**, beside the conversation. A state is only put back for that conversation, and is deleted with it. Incognito conversations are never saved.
- **llama.cpp's own cache in memory is off** (`--cache-ram 0`), because everyone on the server would share it. The operating system keeps recently used files in memory anyway.
- States hold conversation text in the clear. All of them together may take 20 GB; the least recently used go first. None is saved when the disk has less than 5 GB free. Each person can clear their own.

## A model several people use

The prompt a backend has cached can be another person's, and the count of cached tokens tells how much of a guess matches it. A review showed that on a llama.cpp server saved as an OpenAI-style connection.

- The slot is emptied between people whatever kind the connection was saved as, if the program has the request for it.
- Once an outside backend has served two people, its cached counts are no longer shown. The speed of an answer can still give something away; the privacy document says so.
- The built-in runtime's model is loaded or replaced only while the request that needs it has its turn. Before, one person's choice of model could cut off another's reply.

## 50 GB for each person

One person could otherwise fill the disk for everyone. The limit covers a person's folder and workspaces, and the administrator can change it. Saved prompt states do not count, because they make way by themselves. An upload must say how large it is, and its room is reserved until it is stored, so several at once cannot pass the limit together. An agent stops before its next step once the limit is reached; one command can still go over it, up to the limit on a workspace.

## Snapshots stand alone

A workspace snapshot used to build on the one before it, so an old one could not be deleted without the newer ones. Each now stands alone in the app's own store by hash, on every server ([0032](0032-snapshots.md)), with files that are the same stored once. Snapshots older than 30 days are deleted, on start and once a day, and the newer ones still work. A conversation at work is left for the next round, and nothing is stored while the store is being cleaned.

**Checked by** `tests/container/upkeep.ts` (snapshots), `tests/container/backends.ts` (llama.cpp, LM Studio and Ollama), `tests/unit/server/upkeep.test.ts` and `tests/unit/server/hardening.test.ts` (the findings of the review before the end of phase nine).
