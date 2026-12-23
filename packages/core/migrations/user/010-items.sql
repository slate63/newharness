-- A model wrote it while text the person did not write was in the conversation, or it came from somebody else.
ALTER TABLE panel_items ADD COLUMN outside INTEGER NOT NULL DEFAULT 0;
-- It was copied here from another chat, the library or a share.
ALTER TABLE panel_items ADD COLUMN copied INTEGER NOT NULL DEFAULT 0;
-- A model wrote it while text from the web was in the conversation, or it was copied from such an item.
ALTER TABLE panel_items ADD COLUMN web_text INTEGER NOT NULL DEFAULT 0;
-- The assistant may read what was entered in the page.
ALTER TABLE panel_items ADD COLUMN data_open INTEGER NOT NULL DEFAULT 0;
-- A model knows of this version.
ALTER TABLE panel_versions ADD COLUMN seen INTEGER NOT NULL DEFAULT 1;
-- Nobody noted where the text of earlier items came from, so it counts as text from outside. Whether a conversation held text from the web is known.
UPDATE panel_items SET outside = 1;
UPDATE panel_items SET web_text = 1 WHERE conversation_id IN (SELECT id FROM conversations WHERE body LIKE '%"webText":true%') OR conversation_id IN (SELECT conversation_id FROM web_pages);
CREATE INDEX panel_items_updated ON panel_items(updated_at, id);
-- What was entered in a page: a JSON list of pairs, name and value.
CREATE TABLE panel_data (item_id TEXT PRIMARY KEY REFERENCES panel_items(id) ON DELETE CASCADE, body TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL);
-- What the library searches: title and newest version.
CREATE TABLE panel_texts (item_id TEXT PRIMARY KEY REFERENCES panel_items(id) ON DELETE CASCADE, start TEXT NOT NULL, folded TEXT NOT NULL, words TSVECTOR NOT NULL);
CREATE INDEX panel_texts_words ON panel_texts USING gin(words);
