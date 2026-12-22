-- `start` is the part of a key that names it, kept to recognise it. The secret part is kept only as a hash.
-- A removed key stays as an ended row without its name, so that a program still using it is not mistaken for someone guessing.
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, start TEXT NOT NULL UNIQUE, secret_hash TEXT NOT NULL,
  access TEXT NOT NULL, created_at BIGINT NOT NULL, last_used_at BIGINT, expires_at BIGINT, ended INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX api_keys_user ON api_keys(user_id);
