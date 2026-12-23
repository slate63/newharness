-- Where people are told when no page of theirs is open. Kept here so that telling them does not need the tables of a person. `body` holds no secret.
-- `session_id` names no row of `sessions` for certain: a device outlives its session, to be told that it has ended. `endpoint` is the SHA-256 of a
-- browser's push address, so that one address belongs to one person. `paused` is 'failures' or 'sessions-ended', and null while it works.
CREATE TABLE notice_devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_id TEXT,
  kind TEXT NOT NULL, name TEXT NOT NULL, endpoint TEXT UNIQUE, body TEXT NOT NULL,
  created_at BIGINT NOT NULL, last_ok_at BIGINT, failures INTEGER NOT NULL DEFAULT 0, problem TEXT NOT NULL DEFAULT '', paused TEXT
);
CREATE INDEX notice_devices_user ON notice_devices(user_id);
-- What is still to be sent.
CREATE TABLE notice_waiting (id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES notice_devices(id) ON DELETE CASCADE, due_at BIGINT NOT NULL, body TEXT NOT NULL);
CREATE INDEX notice_waiting_due ON notice_waiting(due_at);
