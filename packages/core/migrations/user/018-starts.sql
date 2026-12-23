-- What starts by itself stands in `schedules`. Here is what became of each run, and what has to be known until the next.
CREATE TABLE start_runs (
  id TEXT PRIMARY KEY, start_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, at TEXT NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL,
  conversation_id TEXT, job_id TEXT, content TEXT
);
CREATE INDEX start_runs_start ON start_runs(start_id, at);
CREATE INDEX start_runs_conversation ON start_runs(conversation_id);
CREATE INDEX start_runs_job ON start_runs(job_id);
-- What came in already. Kept apart from the runs, because several calls can make one run and runs are cleared sooner.
CREATE TABLE start_keys (start_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, key TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (start_id, key));
-- `failures`: how many runs in a row have failed.
CREATE TABLE start_state (start_id TEXT PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE, next_at BIGINT NOT NULL, failures INTEGER NOT NULL, body TEXT NOT NULL);
