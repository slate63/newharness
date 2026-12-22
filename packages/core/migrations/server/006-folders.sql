-- Folders of the server's own machine that the administrator offers. `people` is a JSON list of account ids. Without anybody on it there is no row.
CREATE TABLE offered_folders (
  name TEXT PRIMARY KEY, writable INTEGER NOT NULL, people TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL
);
