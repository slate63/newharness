-- Computers that people added, each known by the key it proves at every connection. `abilities` is a JSON list. `shared` is 1 while everybody here may use it.
CREATE TABLE devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, public_key TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL, app_version TEXT NOT NULL, abilities TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
);
CREATE INDEX devices_user ON devices(user_id);
-- The highest number given to a call for each folder, and what a folder that lives on the computer last said of itself. `user_id` names no row of `users`
-- for certain: this outlives an account until the computer has deleted that person's copy. `to_clear` is what is still to be deleted there: '' for nothing,
-- 'all', or ids of conversations with commas.
CREATE TABLE device_folders (
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, folder_id TEXT NOT NULL, user_id TEXT NOT NULL,
  last_n BIGINT NOT NULL DEFAULT 0, body TEXT NOT NULL DEFAULT '{}', to_clear TEXT NOT NULL DEFAULT '', PRIMARY KEY (device_id, folder_id)
);
