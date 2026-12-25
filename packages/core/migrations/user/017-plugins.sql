-- The plugins that a person added. Their files are in the person's folder `plugins`. For a plugin that everyone on the server has, a row holds only this person's own switch.
CREATE TABLE plugins (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, name TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, body TEXT NOT NULL);
-- Lists of plugins, each a file in a repository.
CREATE TABLE catalogues (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, url TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
