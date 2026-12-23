# 0009: How much a model takes is asked from its program

The owner asked that the context length come from the API of the program that runs the model. Before, it was asked once, only from some programs, and kept for ever.

## What is asked

Checked on 2026-12-21 against the documentation or source named here.

| Program | Where | In force | The most the model can do | Source |
|---|---|---|---|---|
| llama.cpp | `/v1/models` | `meta.n_ctx`; with several models `context_length`, if `status.value` is `loaded` or `sleeping` | `meta.n_ctx_train`; `context_length` of a model that is not loaded | `tools/server/README.md`, `server-context.cpp`, `server-models.cpp` |
| llama.cpp | `/props` | `default_generation_settings.n_ctx` | | the same |
| Ollama | `/api/ps` | `context_length` | | `api/types.go`, `server/routes.go` |
| Ollama | `/api/show` | `serving_context_length`, or `num_ctx` in `parameters` | `model_info["<architecture>.context_length"]` | the same, `docs/api.md` |
| LM Studio 0.4 and later | `/api/v1/models` | `loaded_instances[].config.context_length` | `max_context_length` | lmstudio.ai/docs/developer/rest/list |
| LM Studio before | `/api/v0/models` | `loaded_context_length` | `max_context_length` | lmstudio.ai/docs/developer/rest/endpoints; the first field is not documented but was seen in a running copy |
| vLLM, SGLang | `/v1/models` | `max_model_len`; an adapter has that of its `parent` | | `entrypoints/serve/engine/protocol.py`, `http_server.py` |
| OpenRouter | `/v1/models` | the smaller of `context_length` and `top_provider.context_length` | | its API reference |
| Groq, Mistral | `/v1/models` | `context_window` (Groq) | `max_context_length` (Mistral) | their API references |
| Text Generation Inference | `/info` | `max_total_tokens` | | `router/src/lib.rs` |
| Anthropic | `/v1/models` | `max_input_tokens` | | platform.claude.com/docs/en/api/models/list |

A number that is not whole, not positive, or above ten million is ignored.

## Choices

- **What is in force is used in full.** Until 2026-12-22 a chat never had more than 32,768 tokens and agent work never more than 65,536, whatever the program said, so a model with 128k looked as if its length had not been detected. Those numbers are now only assumed while nothing is known. The reply that is asked for stays at a quarter of them, because hosted models refuse a longer one than they can give, and one tool result takes at most 13,000 tokens.
- **In force and maximum are kept apart.** Ollama loads far less than the maximum on most machines, and then drops the start of a long conversation without a word. A maximum is only ever used as an upper bound. While nothing else is known, chats assume 32,768 tokens and agent work 65,536, as before. The list of models and the model menu show only a length that is known, and the maximum where there is one: the owner asked on 2026-12-22 that an assumed number not stand there as if it were the model's. The context meter of a conversation still says what it assumes, because it measures against it.
- **Per request.** llama.cpp's numbers are already per slot. Where LM Studio has a model loaded more than once and the name does not say which, the smallest counts. LM Studio does not document that parallel requests share its length, so it is taken as it is given.
- **A model that is unloaded keeps its last length,** because it is most likely loaded the same way again. It is asked again right after the next reply.
- **No answer changes nothing.** A program that is busy, loading or unreachable keeps the length and maximum it last gave, also on a test. Only one that answers and leaves them out makes them unknown.
- **A connection can be any program, whatever its type says.** The type is easily left as the form had it, and then chats work while the length is never found: until 2026-12-22 a connection to LM Studio that was saved as "Ollama" had only Ollama's addresses asked. Now the program that the type names is asked first, and nothing else if it knows the model by its name and gives its maximum. If it is not there, or if the type is only a format, all the addresses above are tried, at the connection's own address and with its own key and headers. A program that is there but busy is not taken for another one, and one that answers is believed although its list of models does not come. Each address has three seconds. One that is not there is left alone for an hour, one that does not answer for five minutes. "Test connection" asks them all again.
- **A model can go by a name that its program does not list.** LM Studio answers to `gemma-4-12b`, or to any name at all, with the model it has loaded, but lists that one as `google/gemma-4-12b`. A name that is not on the list is taken for the name in the last reply (`model` in the OpenAI-style format, `message.model` in the Anthropic-style one), or else for the only one on the list that differs in nothing but the publisher, the variant after an `@`, the file ending or capitals, or else, in LM Studio, for the only model that is loaded. Between two that are alike nothing is guessed until a reply has said which it was. A name on the list always means that model, and only a reply can say that another one answers to it: an address can lead to one program for its list and to another for the rest. When a reply comes from another model than the length is of, the length is asked again, and what was known about the first one is dropped. If the program gives no answer then, the next reply after a minute asks once more. Names in replies that lead nowhere are not looked up again for an hour. A model that is loaded several times goes by the name of the model, not of the copy, and the smallest copy counts until a reply says which one it was. A refusal gives a limit, and changes nothing else that is known about the model. The settings show the whole name and, where it differs, what the program calls the model.
- **When.** At start, on a test, before a turn if the last answer is older than three minutes, and after a reply if the program had not said. While a program has given only the maximum, which mostly means that the model is not loaded, a turn asks again if the answer is older than ten seconds. A page that shows a length has it asked when it opens and when the person comes back to it, and again after 20 seconds, a minute, and then every five minutes while it is not known, because a model is mostly loaded in another window or on another computer. Coming back starts these pauses over. When the program answers but states neither a length nor a maximum, the page stops asking until the person comes back. Each connection is asked for itself, also when two lead to the same program, and at most every ten seconds. In a conversation it is the model that answers now, which after "Answer again with another model" is not the one the conversation began with. A turn waits 0.7 seconds for a new answer, or three seconds if there never was one. A later answer counts from the next step on.
- **The prefix stays frozen.** The window is not part of what the model reads, so a new length needs no new prefix. A summary is made to fit the new length: long results are shortened first, then the oldest messages left out.
- **A refusal teaches.** The limit in the message is noted, the conversation is summarised and the request tried once more. It holds while the program states the length it stated before, or nothing, until a test that it answers. Text Generation Inference words its two limits differently (`router/src/validation.rs`); its limit for the prompt alone is taken for the whole, which is never too much.
- **A length set by hand always wins,** and then nothing is asked before turns. It can be set for one model, under Adjust, or for all models of a connection, under its custom settings; the one for the model counts first. Until 2026-12-22 there was only the one for the connection, which is wrong where its models differ. Given up again, the program is asked at once.
- **A gateway hides the program, so the program can be named.** A gateway or proxy in front of a model program (Bifrost on the owner's network, LiteLLM, OpenRouter-like routers) passes chats on, but not the addresses above, so a loaded model's length never arrives through it. A connection can therefore name "the address of the model program itself" in its custom settings. Lengths are then asked there and nowhere else: all the addresses above, and its own list of models, because the gateway's list would only say that it knows these names. The key and the headers of the connection are the gateway's and are not sent there. Conversations still go to the connection's address. The address follows the rules of a connection's address: a private one must be allowed by the administrator, a member's must be on the list of hosts, and it is on the network helper's list only while the connection is switched on.
- **A gateway puts a word in front of the name.** `LM Studio/google/gemma-4-12b` at the gateway is `google/gemma-4-12b` in the program. A name is taken for the listed one that is the end of it after a `/`, the longest such, before one that is only alike.
- **A person can ask.** "Check length" on a model asks its program at once, also at addresses that were missing a while ago, and says the answer in words: the length, or only the maximum, or nothing with what to do about it.

## Whether a model sees

The same answers say whether a model can be shown pictures, so since 2026-12-22 it is taken from there, and a person has to say it only where the program does not. Checked that day against the documentation or source named here.

| Program | Where | Sees | Source |
|---|---|---|---|
| LM Studio 0.4 and later | `/api/v1/models` | `capabilities.vision`, also for a model that is not loaded | lmstudio.ai/docs/developer/rest/list, and a running copy |
| LM Studio before | `/api/v0/models` | `type` is `vlm`; `llm` is one that does not | lmstudio.ai/docs/developer/rest/endpoints, and a running copy |
| Ollama | `/api/show` | `capabilities` contains `vision`; an empty list is left out of the answer and says nothing | `api/types.go`, `server/images.go` |
| llama.cpp | `/props` | `modalities.vision` | `tools/server/README.md`, `server-context.cpp` |
| vLLM | | it does not say | `ModelCard` in `entrypoints/serve/engine/protocol.py` |

- **What a person sets wins and stays.** What an earlier version stored as "sees" counts as set by a person, because nothing else could have said so then. Saving other settings of a model says nothing about pictures.
- **A program that says nothing changes nothing.** That is not a no.
- **llama.cpp's `/props` does not name a model.** It speaks of the one that is loaded, so it counts only when the connection has one model to chat with, those entered by hand included. With several models behind one address it does not say.
- **A length set by hand for a connection** no longer keeps a test from asking. Only the length stays as it was set; whether the models see, and what the program calls them, is learned. Before a turn nothing is asked then, as before.

**Not covered.** New versions of llama.cpp also name what a model reads in their list, as `architecture.input_modalities`. They give `["text"]` there too when they do not know, so that is not used.

## Not covered for the length

LiteLLM gives a length only from a table of its own, which says nothing about how a local model was loaded, so it is not used. Name the program's own address there, or set the length by hand. No program is asked to load a model only to learn its length: that takes the memory and time of a real load.

**Checked by** `packages/runtime/src/context.test.ts`, `tests/unit/chats/model-sees.test.ts`, `tests/unit/chats/context-length.test.ts`, `apps/web/src/state/context-length.test.ts`, `apps/web/src/state/models.test.ts` and `tests/e2e/context-length.spec.ts` (with `NH_SCREENSHOTS=1` it also saves pictures in `test-results/context-length`).
