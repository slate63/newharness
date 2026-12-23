-- What a change to one file replaced. The contents lie in the person's snapshot store under these hashes; null means that there was no file.
-- The rows of one action share its `act`. A path that ends in / is a folder. `from_path` is the old name of what was moved to `path`.
-- With `link` the content is where a link led. With `undoable` 0 what was there is gone for good, or is not known.
CREATE TABLE kept_files (
  id TEXT PRIMARY KEY, act TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, path TEXT NOT NULL, before_hash TEXT, after_hash TEXT,
  what TEXT NOT NULL, made_by TEXT NOT NULL, executable INTEGER NOT NULL DEFAULT 0, undoable INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL,
  link INTEGER NOT NULL DEFAULT 0, from_path TEXT
);
CREATE INDEX kept_files_path ON kept_files(workspace_id, path, at);
CREATE INDEX kept_files_act ON kept_files(act);
CREATE INDEX kept_files_conversation ON kept_files(conversation_id);
