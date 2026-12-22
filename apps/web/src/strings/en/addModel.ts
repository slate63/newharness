export const addModel = {
  title: "Add a model", lead: "NewHarness gets its answers from a model program that you run yourself, on the server's machine or another. Connect one and everyone here can chat.",
  steps: [
    "Install a model program if you have none, for example Ollama or LM Studio. A llama.cpp server, vLLM and any program with an OpenAI-compatible or Anthropic-compatible endpoint work too.",
    "Get a model in that program, following its own instructions.",
    "Let the program accept connections from this server. Many answer only their own machine until you change a setting.",
  ],
  connect: "Enter its address", connectAnother: "Connect another program",
  memberTitle: "No model yet", member: "This server has no model yet. Ask your administrator to add one. This page updates by itself when it is ready.",
  lookAgain: "Look again", looking: "Looking", use: "Use this model",
  noneFound: "The model program answered but lists no chat model. Load a model there, then look again.", chooseMain: "Models are connected. Choose which one answers by default.",
} as const;
