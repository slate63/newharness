-- The offer that a skill was added from, and the content it had then.
ALTER TABLE skills ADD COLUMN offer_id TEXT;
ALTER TABLE skills ADD COLUMN offer_hash TEXT;
