/**
 * The unit tests, by subject. A group has one name everywhere: `tests/unit/<group>/`, `pnpm test --project <group>`, and its job on GitHub.
 * A test of one source file lies beside that file and belongs to the group that names its folder here. Any other goes to `tests/unit/<group>/`.
 * `pnpm lint` fails when a test belongs to no group or to two, and when a group has no job on GitHub.
 */
const core = (...folders: string[]) => folders.map((folder) => `packages/core/src/${folder}`);

export const groups: Record<string, { about: string; sources: string[] }> = {
  chats: { about: "Conversations, models, memory, past chats, pictures and attached files", sources: [...core("chats", "comments", "conversation", "items", "knowledge", "memory", "models", "panel", "pictures", "search", "tools"), "packages/runtime"] },
  agents: { about: "Agent work, helpers, jobs, skills, workspaces, permissions and the sandbox's rules", sources: [...core("folders", "helpers", "jobs", "permissions", "skills", "snapshots", "starts", "workfiles", "workspace"), "packages/sandbox"] },
  connections: { about: "MCP servers, services, git hosts and signing in to them", sources: core("connectors", "git-hosts", "personal") },
  web: { about: "Searching the web, reading pages, and what may leave the server", sources: core("online", "research") },
  "hostile-pages": { about: "Pages that try to misuse the assistant, brought in by every way there is", sources: [] },
  server: { about: "Accounts, the HTTP interface, storage, upgrades, archives, notifications and the network helper", sources: [...core("accounts", "address", "archive", "notices", "storage"), "packages/nethelper", "packages/protocol", "apps/server"] },
  interface: { about: "The web interface's own logic and the reading of documents, without a browser", sources: ["apps/web", "packages/documents"] },
};

export const filesOf = (group: string): string[] => [`tests/unit/${group}`, ...(groups[group]?.sources ?? [])].map((folder) => `${folder}/**/*.test.{ts,tsx}`);
