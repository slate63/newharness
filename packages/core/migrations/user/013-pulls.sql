-- Accounts at git hosts. Their tokens are kept with the other secrets and never here.
CREATE TABLE git_hosts (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL);
-- What the host said last, and what the person chose about watching. A copy that can be asked for again.
CREATE TABLE pulls (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, host_id TEXT NOT NULL REFERENCES git_hosts(id) ON DELETE CASCADE, number INTEGER NOT NULL, body TEXT NOT NULL,
  UNIQUE (workspace_id, host_id, number)
);
