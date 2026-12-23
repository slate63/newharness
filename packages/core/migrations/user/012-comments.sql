-- What a person wrote about lines of a file, a change or a plan. `event_id` is the message it went with. That alone does not make it sent: the message
-- must be in the history with what the comments say, or wait to be read.
CREATE TABLE line_comments (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, event_id TEXT, body TEXT NOT NULL
);
CREATE INDEX line_comments_conversation ON line_comments(conversation_id);
