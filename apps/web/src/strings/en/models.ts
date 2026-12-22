export const models = {
  connections: "Connections", connectionsHelp: "Each connection is a program that runs models. Whichever machine runs it receives the text of the conversations that use it.", add: "Add a connection",
  none: "There are no connections yet. Add the address of a program that runs models, such as Ollama or LM Studio.", shared: "Shared with everyone", personal: "Only you", disabled: "Switched off", hasKey: "Key saved",
  receives: (machine: string) => `Conversation text goes to ${machine}`,
  kinds: { llamacpp: "llama.cpp server", ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", openai: "OpenAI-compatible endpoint", anthropic: "Anthropic-compatible endpoint" },
  test: "Test connection", testing: "Testing", testOk: (count: number) => (count === 1 ? "The connection works and lists 1 model." : `The connection works and lists ${count} models.`),
  delete: "Delete", deleteTitle: "Delete this connection?", deleteText: (name: string) => `Conversations that used "${name}" stay, but cannot be continued with its models.`,
  list: (name: string) => `Models on ${name}`, noModels: "This connection lists no models. Load one in the model program, then test the connection.", show: "Show in the picker", showModel: (name: string) => `Show ${name} in the picker`,
  probe: "Check abilities", probing: "Checking", tools: "Tools", reasoning: "Reasoning", vision: "Images", unknown: "not checked", supports: "yes", lacks: "no", embedding: "Embedding",
  length: {
    byHand: (size: string) => `Context length ${size}, set by hand`, reported: (size: string) => `Context length ${size}, reported by the program`,
    most: (size: string) => `Model maximum ${size}`, listedAs: (name: string) => `The program calls it ${name}`, enter: "You can enter one length for all models of this connection: Edit, Custom settings, Window.",
  },
  cache: { confirmed: "Cache works", "not confirmed": "Cache not confirmed" }, cacheHelp: "Not confirmed means replies may start slowly, because the program may read the whole conversation again each time.",
  adjust: "Adjust", sampling: "Sampling", samplingHelp: "Leave a box empty to use the model program's own value.",
  samplingNames: { temperature: "Temperature", top_p: "Top P", top_k: "Top K", min_p: "Min P", presence_penalty: "Presence penalty" }, visionFlag: "This model can see images",
  roles: "Which model does what", rolesHelp: "The main model answers unless you pick another one for a chat.", main: "Main", mainHelp: "Answers in conversations", utility: "Utility", utilityHelp: "Writes titles and summaries", embeddingRole: "Search",
  embeddingHelp: "Finds related passages in files", unassigned: "None",
} as const;
