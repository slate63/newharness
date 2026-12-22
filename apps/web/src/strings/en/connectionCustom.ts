export const connectionCustom = {
  title: "Custom settings", help: "For endpoints that differ from the usual. Everyone on this server can see the path, model names, extra fields and header names of a shared connection, so put secrets in the key or in the values of the headers.",
  path: "API path", pathHelp: "Where the API starts at this address. Empty means /v1.",
  models: "Model names", modelsHelp: "One per line. Offered besides the models the endpoint lists, for one that lists none or not all.", badModels: "Enter at most 100 names, each at most 300 characters long.",
  window: "Window, in tokens", windowHelp: "How much text the model can take at once. Leave it empty and the server asks the program, and asks again when the answer may have changed. A number here counts for every model of this connection and always wins.",
  atOnce: "Requests at once", atOnceHelp: "From 1 to 16. With more than 1, helpers in agent work, or several jobs of one person, can run side by side. This is only faster if the model program can really work on several at once. On a llama.cpp server they may have to share the window, so each can get less.",
  offers: (count: number) => `The model program offers ${count}.`, usesOffered: (count: number) => `The server uses no more than ${count}.`,
  body: "Extra request fields", bodyHelp: 'JSON, added to every chat request. For example {"chat_template_kwargs": {"enable_thinking": false}} turns off thinking in some programs.', badBody: 'This must be a JSON object, like {"chat_template_kwargs": {"enable_thinking": false}}.',
  headers: "Extra headers", headersHelp: "One per line, as Name: value. Sent with every request. The values are kept encrypted and are never shown again.",
  headersKept: (names: string) => `Saved: ${names}. Leave the box empty to keep them. Whatever you enter replaces all of them.`, headersReplaced: (names: string) => `Saving replaces the saved headers: ${names}.`, headersRemove: "Remove the saved headers",
  badHeader: (line: number) => `Line ${line} is not a usable header. Write it as Name: value.`, twiceHeader: (name: string) => `The header ${name} is there twice.`,
} as const;
