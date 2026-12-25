-- Copies of helpers and skills that people offer to others. `content` is the file of a helper, or a zip with the folder of a skill.
CREATE TABLE offers (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  kind TEXT NOT NULL, name TEXT NOT NULL, about TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  for_all INTEGER NOT NULL, content BYTEA NOT NULL
);
CREATE UNIQUE INDEX offers_name ON offers(owner_id, kind, name);
