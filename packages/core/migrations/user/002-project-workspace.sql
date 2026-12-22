-- The folder a project's agent work happens in. It may be deleted while the project stays.
ALTER TABLE projects ADD COLUMN workspace_id TEXT;
