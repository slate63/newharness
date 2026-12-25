-- Reviews of changes. The pieces stand in the body with their text, so that a review that goes on asks about the same text.
CREATE TABLE reviews (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, state TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE review_findings (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE, place INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX review_findings_review ON review_findings(review_id, place);
