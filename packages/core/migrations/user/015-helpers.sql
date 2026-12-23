-- Helpers that a person described. `text` is null for one that lies elsewhere, such as in a workspace: then the row keeps only what the person set.
CREATE TABLE helpers (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL,
  source TEXT NOT NULL, place_id TEXT, name TEXT NOT NULL, enabled INTEGER NOT NULL, pinned INTEGER NOT NULL,
  text TEXT, notes TEXT NOT NULL DEFAULT '', offer_id TEXT, offer_hash TEXT
);
CREATE UNIQUE INDEX helpers_place ON helpers(source, coalesce(place_id, ''), name);
ALTER TABLE memory_proposals ADD COLUMN helper_id TEXT REFERENCES helpers(id) ON DELETE CASCADE;
