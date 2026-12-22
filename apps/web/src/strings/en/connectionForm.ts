export const connectionForm = {
  addTitle: "Add a connection", editTitle: "Edit connection", kind: "Program or format", formatHelp: "This is a format that many local programs can serve, not a company's service. Conversations go only to the address below.", name: "Name", address: "Address", addressHelp: "From inside a container, the machine running Docker is usually host.docker.internal, not localhost.",
  key: "Key", keyHelp: "Only if the program asks for one. Kept encrypted on the server.", keyKept: "A key is saved. Leave this empty to keep it.", keyMoved: "A saved key and saved headers belong to the old address and are removed when you save. Enter them again if the new address needs them.", scope: "Who can use it", scopeShared: "Everyone on this server", scopePersonal: "Only me",
  allowPrivate: "Allow this private address", allowPrivateHelp: "The server refuses addresses on private networks unless they are listed. This adds it to the list.",
  enabled: "Switched on", statement: (machine: string) => `The text of every conversation that uses this connection is sent to ${machine}, including attached files.`,
  statementEmpty: "Enter the address to see which machine will receive conversation text.", submit: "Save and test", badAddress: "Enter a full address that starts with http:// or https://.",
} as const;
