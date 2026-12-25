-- Copies that people show to others. What a copy holds is in <data>/shares/<owner>/<id>/copy.json.
CREATE TABLE shares (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, conversation_id TEXT NOT NULL, item_id TEXT, title TEXT NOT NULL,
  audience TEXT NOT NULL, follows INTEGER NOT NULL, revision INTEGER NOT NULL, bytes BIGINT NOT NULL, problem TEXT NOT NULL DEFAULT '', secret_hash TEXT UNIQUE, created_at TEXT NOT NULL, ends_at TEXT
);
CREATE INDEX shares_owner ON shares(owner_id);
CREATE INDEX shares_source ON shares(conversation_id);
-- Whom a copy is for, and when each of them first opened it. For a copy that is for everyone, a row is written when somebody opens it.
CREATE TABLE share_people (share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, seen_at TEXT, PRIMARY KEY (share_id, user_id));
