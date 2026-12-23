-- The addresses at which other programs start work. `id` is what stands in the address. One that has ended never works again, also when its start is called by programs once more.
CREATE TABLE start_addresses (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, start_id TEXT NOT NULL, last_used_at BIGINT, ended INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX start_addresses_start ON start_addresses(user_id, start_id) WHERE ended = 0;
