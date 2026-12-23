-- States of files, and single contents, that must outlive the 30 days or belong to no message.
CREATE TABLE snapshot_pins (snapshot TEXT NOT NULL, workspace_id TEXT NOT NULL, why TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (snapshot, workspace_id, why));
CREATE INDEX snapshot_pins_workspace ON snapshot_pins(workspace_id);
