# 0013: No built-in engine

The spec put a small llama.cpp server in the image, with a catalogue of models to download and run on the processor. The owner decided to remove it completely. NewHarness now only connects to model programs that people run themselves: Ollama, LM Studio, llama.cpp, vLLM, or anything that speaks one of the two formats in [0005](0005-endpoints-and-storage.md).

**What went.** The engine and its place in the image, the catalogue, the downloads, the fit label and memory rule, the `models` volume, and the saved prompt states that only the engine used. So did the server setting for a larger window, which changed only how the engine loaded a model. The network helper has one purpose fewer: the server no longer contacts Hugging Face.

**What it costs.** A server without a model program cannot answer. The first screen therefore asks for the address of one.

The catalogue also knew, for some model files, how they are best sampled and whether they see images. For a model that is found from now on, the model program's own sampling applies, and whether it sees images is ticked by hand under **Models**. Models a server already knew keep what was saved. The conformance suite likewise uses the program's own sampling, and its edit test now covers only the formats the instructions ask for: short files written whole, long ones edited.

**What stays for shared model programs.** The protection between people in 0005 was never about the engine. When the next request on a backend is for a different person, its slot is cleared where the program allows it. Once a backend has served two people, its cached token counts are hidden.

**Existing servers** upgrade by themselves at the start:

- The engine's connection is removed, and the roles that pointed at it are free for a model from another connection.
- Its saved prompt states and working folder in the `data` volume are deleted. They held conversation text, and nothing reads them any more.
- A conversation or job that used the engine keeps its history. From its next message it goes on with the server's main model, which is recorded in the conversation. Before that message is sent, the page names the model and machine that will receive the conversation. Without a model, the server says that one must be added. Jobs wait at the start until every connection has been asked for its models, if none is known yet. A schedule that named the engine uses the main model.
- This happens only for the engine. When somebody deletes a connection themselves, its conversations do not move by themselves, because their text would go to a machine nobody chose.
- Model files are never touched. A container that is still started with a folder at `/models`, `NH_MODELS_DIR` or `NH_LLAMA_SERVER` starts as usual, and these mean nothing to it.

**Checked by** `tests/unit/server/upgrade.test.ts` and `tests/e2e/models.spec.ts`, `tests/unit/server/hardening.test.ts` (the protection between people), and `tests/container/readme-commands.sh`, which starts the server with such an old folder and settings.
