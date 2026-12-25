-- The plugins that everyone on this server has. Their files are in the server's folder `plugins`.
CREATE TABLE plugins (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, name TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, body TEXT NOT NULL);
