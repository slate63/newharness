-- What the notes of a helper, and one that waits for the person, were written after: 'outside' for text the person did not write, 'web' for text from the web, or ''.
ALTER TABLE helpers ADD COLUMN notes_from TEXT NOT NULL DEFAULT '';
ALTER TABLE memory_proposals ADD COLUMN notes_from TEXT NOT NULL DEFAULT '';
