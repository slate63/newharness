-- What a person's MCP servers were used for: which tool, when, for which conversation, whether it worked and whether the person was asked first. What was sent and
-- what came back stand only in the conversation. A deleted conversation leaves its calls without it, and an incognito one leaves none.
CREATE TABLE connector_calls (
  id TEXT PRIMARY KEY, connector_id TEXT NOT NULL, tool TEXT NOT NULL, conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  at TEXT NOT NULL, ok BOOLEAN NOT NULL, asked BOOLEAN NOT NULL
);
CREATE INDEX connector_calls_recent ON connector_calls(connector_id, at);
