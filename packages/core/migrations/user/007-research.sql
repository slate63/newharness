-- Research on the web that a person started. It belongs to a chat and goes with it.
CREATE TABLE research (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, state TEXT NOT NULL, created_at TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX research_conversation ON research(conversation_id);
-- What is done of it: each answer of the model and each page read, so that nothing is done twice. `ms`: the time it was at work since the piece before.
CREATE TABLE research_pieces (research_id TEXT NOT NULL REFERENCES research(id) ON DELETE CASCADE, step TEXT NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, ms INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (research_id, step, key));
