-- Where a memory was brought over from, and with which lot. Both empty for the others.
ALTER TABLE memories ADD COLUMN source TEXT;
ALTER TABLE memories ADD COLUMN import_id TEXT;
CREATE INDEX memories_import ON memories(import_id);
