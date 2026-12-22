-- The folder a project's agent work happens in. It may be deleted while the project stays.
ALTER TABLE projects ADD COLUMN workspace_id TEXT;
-- Where git stood in an agent's workspace when an event of its conversation happened. `move` names the last time git put another commit's files there.
CREATE TABLE stands (event_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, place TEXT NOT NULL, move TEXT NOT NULL);
CREATE INDEX stands_conversation ON stands(conversation_id);
