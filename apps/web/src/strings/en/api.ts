export const api = {
  keys: "API keys", keysHelp: "With a key, a program of yours can do what you can do here. Give each program its own, so that you can remove one without the others.", make: "Make a key", none: "There are no keys yet.",
  access: { read: "Reading only", change: "Reading and changing" }, accessHelp: { read: "It can look at everything you can see, and change nothing.", change: "It can also change and delete things, start work and answer permission requests in your name. Never your password, second factor or API keys." },
  name: "Name", nameHelp: "What will use it, for example Backup script.", needsName: "Give the key a name.", may: "What it may do", end: "Works until (optional)", endHelp: "Empty means until you remove it.", endPast: "Choose today or a later day.",
  created: (when: string) => `Made ${when}`, lastUsed: (when: string) => `Last used ${when}`, neverUsed: "Never used", endsOn: (when: string) => `Works until ${when}`, endedOn: (when: string) => `Ended ${when}`, noEnd: "No end date", expired: "Ended",
  removeLabel: (name: string) => `Remove the key ${name}`, removeTitle: (name: string) => `Remove the key ${name}?`, removeText: "Programs that use it are refused from now on. This cannot be undone.", remove: "Remove the key", removed: (name: string) => `The key ${name} is removed.`,
  madeTitle: (name: string) => `Your key for ${name}`, madeText: "Copy it to the program now. Whoever has it can use this server as you, so keep it like a password.", key: "Key", copyKey: "Copy the key", shownOnce: "This is the only time the key is shown.", haveIt: "I have it",
  use: "Using a key", useHelp: "Send the key with every request. What needs your password here needs it there too.", example: "Example", copyExample: "Copy the example",
  describedBefore: "Everything a key can do is listed in the ", described: "API description", describedAfter: ", an OpenAPI file that many tools can read.",
} as const;
