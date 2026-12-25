type Kinds = Record<"skill" | "command" | "helper" | "hook" | "mcp-server" | "other", number>;
const counted = (count: number, one: string, many: string): string[] => (count ? [`${count} ${count === 1 ? one : many}`] : []);
const joined = (parts: readonly string[]): string => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

export const plugins = {
  title: "Plugins", lead: "A plugin brings several things at once: skills, helpers, things at fixed points and MCP servers.", addFile: "Add a file", addFileHint: "A .zip, .tar or .tar.gz of at most 50 MB", addAddress: "Add by address", installed: "Installed", empty: "You have no plugins yet.",
  addressTitle: "Add a plugin by its address", address: "Address", addressHelp: "Of a repository, such as https://github.com/acme/review-kit, or of a .zip file. You see all it brings before anything is installed.", look: "Look at it", looking: "Fetching…",
  addTitle: (name: string, version: string) => `Add “${name}”${version ? ` ${version}` : ""}?`, updateTitle: (name: string, version: string) => `Update “${name}”${version ? ` to ${version}` : ""}?`, updates: "You have a plugin of this name. This one takes its place, and what you agreed to stays only where nothing changed.",
  from: (from: string) => `From ${from}`, commit: (commit: string) => `commit ${commit}`, by: (author: string) => `by ${author}`, licence: (licence: string) => `Licence ${licence}`, noLicence: "No licence named",
  first: "Look first at what can act by itself", then: "Then what the model reads", unused: "Not used here", removed: "No longer there", nothing: "Nothing of it can be used here.",
  types: { skill: "Skill", command: "Command", helper: "Helper", hook: "At a fixed point", "mcp-server": "MCP server", other: "Other" },
  willBe: { ready: "", "needs-agreement": "Off until you agree", "needs-values": "Needs values from you", unusable: "Cannot be used" }, is: { ready: "In use", "needs-agreement": "Not agreed to yet", "needs-values": "Needs values from you", unusable: "Cannot be used" },
  changes: { new: "New", changed: "Changed", removed: "Removed", same: "The same" }, show: "Show", showPart: (name: string) => `Show ${name}`, nowText: "Installed now", newText: "In the new version", noText: "It holds no text.",
  forAll: "For everyone on this server", forAllHelp: "Everyone gets it. Each person still agrees to hooks and MCP servers, gives values of their own and can switch it off.", install: "Install", update: "Update", installing: "Installing…", done: (name: string) => `${name} is installed.`,
  switchOn: (name: string) => `Switch on ${name}`, more: (name: string) => `More for ${name}`, everyone: "For everyone", newer: (version: string) => `Newer version: ${version}`, parts: "What it brings", brings: (kinds: Kinds) => joined([...counted(kinds.skill, "skill", "skills"), ...counted(kinds.command, "command", "commands"), ...counted(kinds.helper, "helper", "helpers"), ...counted(kinds.hook, "hook", "hooks"), ...counted(kinds["mcp-server"], "MCP server", "MCP servers")]),
  lookNewer: "Look for a newer version", none: (name: string) => `There is no newer version of ${name}.`, weekly: "Look for a newer version once a week", weeklyHelp: "It only looks. Nothing is installed by itself.", lookedAt: (when: string) => `Last looked ${when}`,
  back: (version: string) => `Go back to ${version}`, backTitle: (name: string, version: string) => `Go back to ${name} ${version}?`, backText: "What you had agreed to in that version holds again. You can change back in the same way.", wentBack: (name: string) => `${name} is the version before again.`,
  remove: "Remove", removeTitle: (name: string) => `Remove ${name}?`, removeText: (kinds: Kinds, servers: readonly string[]) => {
    const all = joined([...counted(kinds.skill + kinds.command, "skill", "skills"), ...counted(kinds.helper, "helper", "helpers"), ...counted(kinds.hook, "hook", "hooks"), ...(servers.length ? [`the MCP server${servers.length === 1 ? "" : "s"} ${joined(servers)} with ${servers.length === 1 ? "its" : "their"} saved keys`] : [])]);
    return all ? `Removes ${all}.` : "Its files are deleted from the server.";
  }, removeForAll: "It goes for everyone on this server.",
  open: "Open", agreeTo: "Look and agree", giveValues: "Give values",
  lists: "Lists of plugins", listsLead: "A repository can hold a list of plugins. None is built in. Looking at one installs nothing.", addList: "Add a list", listTitle: "Add a list of plugins", listHelp: "Of a repository with a list, such as https://github.com/acme/plugins.", add: "Add", addPlugin: (name: string) => `Add ${name}`, noLists: "You have not added a list.", openList: (name: string) => `Open ${name}`, removeList: (name: string) => `Remove ${name}`, emptyList: "This list is empty.", readAt: (when: string) => `Read ${when}`,
  belongs: (name: string) => `Plugin ${name}`, goes: "It came with a plugin and goes with it.", toPlugins: "To the plugins",
} as const;
