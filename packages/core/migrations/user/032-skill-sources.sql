-- Repositories a person keeps to look for skills in, with what was found when they last read them.
CREATE TABLE skill_sources (id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL, url TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
-- Where a skill was fetched from. `hash`: of the skill's own files as its author wrote them. `seen`: the last commit that was compared with them.
CREATE TABLE skill_origins (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  source TEXT NOT NULL, project_id TEXT, name TEXT NOT NULL, seen TEXT NOT NULL, newer INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE UNIQUE INDEX skill_origins_place ON skill_origins(source, coalesce(project_id, ''), name);
