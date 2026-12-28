-- Lines that turn bug reports into checked repairs. A workspace has at most one, because its copies are counted together.
CREATE TABLE factory_lines (
  id TEXT PRIMARY KEY, version INTEGER NOT NULL, hash TEXT NOT NULL, updated_at TEXT NOT NULL,
  workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE, body TEXT NOT NULL
);
-- `workspace_id` is the copy an order works in. It refers to nothing, so that an order whose copy was deleted can say so.
-- `tests`: how often each test passed before the work. Apart from the body, because it is large and rarely read.
CREATE TABLE work_orders (
  id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, version INTEGER NOT NULL, hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  line_id TEXT NOT NULL REFERENCES factory_lines(id) ON DELETE CASCADE, state TEXT NOT NULL, workspace_id TEXT, body TEXT NOT NULL, tests TEXT
);
CREATE INDEX work_orders_workspace ON work_orders(workspace_id);
CREATE INDEX work_orders_line ON work_orders(line_id, state);
-- Only added to: one line for each change of state, and for what else is worth knowing.
CREATE TABLE work_order_log (
  order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE, seq INTEGER NOT NULL, at TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY (order_id, seq)
);
