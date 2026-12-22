-- One person's tables. Every item a user makes has an id, a version counter, a content hash and the time of its last change.
CREATE TABLE conversations (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL,
  title TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, project_id TEXT, head TEXT, body TEXT NOT NULL
);
CREATE INDEX conversations_updated ON conversations(updated_at);
-- Append-only. A branch is a second event with the same parent.
CREATE TABLE events (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  parent_id TEXT, kind TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, UNIQUE (conversation_id, seq)
);
-- What the model is sent for a prefix event; kept apart because the interface does not need it.
CREATE TABLE prefixes (event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE, body TEXT NOT NULL);
-- What search looks through. `event_id` is empty for a title. `folded` has no capitals or accents, and `words` is the set of its words.
CREATE TABLE search_texts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
  at TEXT NOT NULL, text TEXT NOT NULL, folded TEXT NOT NULL, words TSVECTOR NOT NULL
);
CREATE INDEX search_texts_words ON search_texts USING gin(words);
CREATE INDEX search_texts_conversation ON search_texts(conversation_id);
CREATE INDEX search_texts_event ON search_texts(event_id);
CREATE TABLE attachments (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, body TEXT NOT NULL);
CREATE INDEX attachments_conversation ON attachments(conversation_id);
CREATE TABLE settings (name TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, value TEXT NOT NULL);
CREATE TABLE connections (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL);
-- A skill's files are in the user's skills folder; this records the user's choices about it. Bundled skills appear once changed.
CREATE TABLE skills (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  name TEXT NOT NULL, project_id TEXT, source TEXT NOT NULL, enabled INTEGER NOT NULL, pinned INTEGER NOT NULL, load_consent TEXT
);
CREATE UNIQUE INDEX skills_place ON skills(source, coalesce(project_id, ''), name);
CREATE TABLE approval_rules (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, workspace_id TEXT, rule TEXT NOT NULL);
CREATE UNIQUE INDEX approval_rules_place ON approval_rules(coalesce(workspace_id, ''), rule);
CREATE TABLE projects (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL,
  name TEXT NOT NULL, instructions TEXT NOT NULL, notes TEXT NOT NULL, memory INTEGER NOT NULL
);
CREATE TABLE project_files (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, media_type TEXT NOT NULL,
  bytes BIGINT NOT NULL, characters BIGINT NOT NULL, state TEXT NOT NULL, problem TEXT NOT NULL, hash TEXT NOT NULL, added_at TEXT NOT NULL,
  UNIQUE (project_id, name)
);
CREATE TABLE passages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, file_id TEXT NOT NULL REFERENCES project_files(id) ON DELETE CASCADE, seq INTEGER NOT NULL, heading TEXT NOT NULL, text TEXT NOT NULL,
  words TSVECTOR NOT NULL, embedding BYTEA, embedding_model TEXT
);
CREATE INDEX passages_file ON passages(file_id);
CREATE INDEX passages_words ON passages USING gin(words);
CREATE TABLE memories (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL,
  text TEXT NOT NULL, conversation_id TEXT, embedding BYTEA, embedding_model TEXT
);
CREATE TABLE memory_proposals (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, text TEXT NOT NULL, conversation_id TEXT NOT NULL, created_at TEXT NOT NULL, reason TEXT NOT NULL
);
-- Which conversations the idle review has read, and how far.
CREATE TABLE memory_reviews (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE, seq INTEGER NOT NULL);
-- The content of each version is a plain file in the conversation's folder.
CREATE TABLE panel_items (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, type TEXT NOT NULL, title TEXT NOT NULL, language TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX panel_items_conversation ON panel_items(conversation_id);
CREATE TABLE panel_versions (
  item_id TEXT NOT NULL REFERENCES panel_items(id) ON DELETE CASCADE, number INTEGER NOT NULL, at TEXT NOT NULL, made_by TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (item_id, number)
);
CREATE TABLE connectors (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL);
-- One person's choices about a connector, shared or their own.
CREATE TABLE connector_choices (connector_id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT NOT NULL, body TEXT NOT NULL);
-- A snapshot of the workspace from just before a user message.
CREATE TABLE checkpoints (event_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, snapshot TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX checkpoints_conversation ON checkpoints(conversation_id);
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE, state TEXT NOT NULL, place DOUBLE PRECISION NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE job_events (job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, seq INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (job_id, seq));
CREATE TABLE schedules (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL);
