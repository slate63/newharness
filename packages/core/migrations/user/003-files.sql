-- A file that a step made or a tool handed over. What it holds now is read from the disk. `place`: `chat` for the chat's own folder, `workspace`, or `tool`
-- for what tools handed over; `path` is relative to it. `picture`: a `Picture` as JSON. `changed_at` is the file's own time.
CREATE TABLE made_files (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  place TEXT NOT NULL, path TEXT NOT NULL, media_type TEXT NOT NULL, bytes BIGINT NOT NULL, picture TEXT, made_at TEXT NOT NULL, changed_at TEXT NOT NULL,
  UNIQUE (conversation_id, place, path)
);
CREATE INDEX made_files_changed ON made_files(changed_at, id);
