/**
 * The unit tests, by subject. A group has one name everywhere: `tests/unit/<group>/`, `pnpm test --project <group>`, and its job on GitHub.
 * A test of one source file lies beside that file and belongs to the group that names its folder here. Any other goes to `tests/unit/<group>/`.
 * `pnpm lint` fails when a test belongs to no group or to two, and when a group has no job on GitHub.
 */
const core = (...folders: string[]) => folders.map((folder) => `packages/core/src/${folder}`);

export const groups: Record<string, { about: string; sources: string[] }> = {
  chats: { about: "Conversations, models, memory, past chats, pictures and attached files", sources: [...core("chats", "comments", "conversation", "items", "knowledge", "memory", "models", "panel", "pictures", "search", "tools"), "packages/runtime"] },
  agents: { about: "Agent work, helpers, jobs, skills, workspaces, permissions, the sandbox's rules and the built-in shell", sources: [...core("folders", "helpers", "jobs", "permissions", "skills", "snapshots", "starts", "workfiles", "workspace"), "packages/sandbox", "packages/engine"] },
  connections: { about: "MCP servers, services, git hosts and signing in to them", sources: core("connectors", "git-hosts", "personal") },
  web: { about: "Searching the web, reading pages, and what may leave the server", sources: core("online", "research") },
  "hostile-pages": { about: "Pages that try to misuse the assistant, brought in by every way there is", sources: [] },
  server: { about: "Accounts, the HTTP interface, storage, upgrades, archives, notifications and the network helper", sources: [...core("accounts", "address", "archive", "notices", "storage"), "packages/nethelper", "packages/protocol", "apps/server", "scripts"] },
  interface: { about: "The web interface's own logic and the reading of documents, without a browser", sources: ["apps/web", "packages/documents"] },
};

export const filesOf = (group: string): string[] => [`tests/unit/${group}`, ...(groups[group]?.sources ?? [])].map((folder) => `${folder}/**/*.test.{ts,tsx}`);

/** Test files that take over 30 seconds alone. `pnpm test:quick` leaves them out unless they or the source file beside them were changed. `pnpm test` and GitHub run them all. */
export const slow: string[] = [
  "packages/core/src/online/clean-page.test.ts",
  "tests/unit/agents/unattended.test.ts",
  "tests/unit/agents/watcher.test.ts",
  "tests/unit/connections/built-in-mcp.test.ts",
  "tests/unit/connections/connectors.test.ts",
  "tests/unit/connections/paste-sign-in.test.ts",
  "tests/unit/hostile-pages/hostile-pages-1.test.ts",
  "tests/unit/hostile-pages/hostile-pages-2.test.ts",
  "tests/unit/hostile-pages/hostile-pages-3.test.ts",
  "tests/unit/hostile-pages/hostile-pages-4.test.ts",
  "tests/unit/hostile-pages/hostile-pages.test.ts",
  "tests/unit/web/leaving.test.ts",
  "tests/unit/web/research-gather.test.ts",
  "tests/unit/web/research-whole.test.ts",
  "tests/unit/web/web-tools.test.ts",
];

/** The browser tests, by subject: the files of `tests/e2e/` without `.spec.ts`. Each group is a job on GitHub too, and both take about as long. */
export const browserGroups: Record<string, { about: string; files: string[] }> = {
  "chats-and-agents": {
    about: "Conversations, models at work, agent work, helpers, skills, research, and what is attached or shown beside them",
    files: [
      "agent", "auto-compact", "background", "change-model", "changes", "chat", "chat-scroll", "clone", "code-colours", "commands", "comments", "comments-on-plans",
      "composer", "context-length", "go-on", "goal", "helper-command", "helpers-at-work", "helpers-of-ones-own", "instructions-trust", "knowledge", "leaving",
      "new-workspace-late", "offered-folders", "other-model", "own-default", "panel", "panel-links", "past-chats", "photo", "picked-chat", "pictures",
      "read-aloud", "read-picture", "reply-statistics", "requests-at-once", "research", "send-menu", "send-while-working", "skills", "slow-replies", "smaller-picture",
      "starts", "swarm", "time-zone", "true-words", "undo", "unread", "upload-workspace", "web-chat", "web-sources", "workfiles", "workspace-archive",
    ],
  },
  "files-and-settings": {
    about: "Items and files, settings, accounts, connections, notifications and installing the app",
    files: [
      "accounts", "address", "api", "api-reference", "appearance", "back-and-return", "built-in-mcp", "connectors", "diff-colours", "endpoints",
      "export", "file-colours", "file-editor", "files", "git-hosts", "guided-setup", "home-network", "install", "item-editing", "item-marking", "item-pictures",
      "keep-items", "library", "memory-import", "models", "notice-devices", "notifications", "printing", "safe-address", "services", "session-place",
      "settings-menu", "share", "sheet", "sheet-export", "slides", "viewer-colours", "web-settings", "worker", "workspace-servers",
      "workspace-servers-menu",
    ],
  },
};
