-- What happens at fixed points of the work. The body of a hook from a file says only so, and where the address is that it reaches: then the row keeps no more than its switch.
CREATE TABLE hooks (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, enabled INTEGER NOT NULL, place DOUBLE PRECISION NOT NULL, body TEXT NOT NULL
);
