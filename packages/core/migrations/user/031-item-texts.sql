-- The time of the item's last change when this was written. Another one means that it has changed since.
ALTER TABLE panel_texts ADD COLUMN at TEXT NOT NULL DEFAULT '';
