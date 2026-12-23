# 0016: Several requests at once to one model

Helpers can be planned to work side by side (record 0012), but a model served one request at a time, so they waited for each other. A model connection now says how many requests it may work on at once: **Requests at once**, a whole number from 1 to 16. It is 1 until a person changes it.

## What llama.cpp states

Checked on 2026-12-21 in `tools/server/README.md`, `tools/server/server.cpp`, `tools/server/server-context.cpp`, `tools/server/server-models.cpp` and `src/llama-context.cpp` on the main branch of [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp/tree/master/tools/server).

- `/props` gives `total_slots`, the number of requests it can work on together (`--parallel`). Left to itself, the program makes four. With several models behind one address (router mode), `/props` does not give it.
- `default_generation_settings.n_ctx` in `/props` and `meta.n_ctx` in `/v1/models` are **for one slot**, not in total. So the context length is used as it is stated, never divided again.
- With `--parallel N`, the window given by `--ctx-size` is split among the slots. When the program chooses the number itself, or with `--kv-unified`, each slot may use the whole window but all of them share its room. `/props` does not say which of the two it is. When the shared room is full, a new version pauses the newest request and reads it again later (`--kv-unified-preempt`).
- `POST /slots/{id}?action=erase` empties one slot, waits while that slot is at work, and answers with its `id_slot`. A number it does not have gets status 400. Without `--slot-save-path` every such request gets 501.

## Choices

- **What the program offers is shown, not used.** More at once can split the window or slow a small machine, so a person decides. If the number set is higher than the offer, the offer counts. It is asked for at the start, on saving and on **Test connection**. A program that does not answer keeps its last offer; one that answers without a number has none.
- **One person at a time, always.** Several requests at once are all from the same person. Before another person's request starts, all of them have ended and the slots have been emptied. The first request after a change runs alone until then.
- **Whose turn it is.** Chats come before jobs, and jobs before titles and summaries. Within these, whoever was served longest ago goes next. Only the request whose turn it is may start. If it is another person's, nobody else's is started before it, even with places free. So nobody is starved by a person with many helpers. While two people both want the model, they mostly take turns one request at a time.
- **Raising and lowering** count from the next request on. Nothing under way is cut short.
- **Several connections to one address** share a queue, as before. While requests through different connections are under way, the smallest of their numbers counts.
- **All slots are emptied,** by going through them until the program says that there is no such slot. llama.cpp may use any of its slots, also when only one request is sent at a time, so the number set now or earlier says nothing about which hold text. One slot that cannot be emptied does not keep the others from it.
- **A parent holds no place** while its helpers work. The person's own chat is at least as urgent as any helper. A helper asks for its next place only after its reply, so a chat that is already waiting usually gets the first place that becomes free.
- **Embeddings** keep a queue of their own with one request at a time.

**What is given up.** With two people busy there is little to win from several at once. If a llama.cpp server shares its room among the slots, several long conversations at once can fill it, and the server cannot see that beforehand. Emptying a slot does not empty llama.cpp's separate prompt cache in memory (`--cache-ram`), as before.

**Checked by** `packages/core/src/models/queue.test.ts`, `packages/core/src/models/shared-slots.test.ts`, `packages/runtime/src/context.test.ts`, `tests/unit/chats/requests-at-once.test.ts` and `tests/e2e/requests-at-once.spec.ts`. `node tests/conformance/parallel.ts --address <address>` times eight small tasks with 1, 2 and 4 at once on a model of your own.
