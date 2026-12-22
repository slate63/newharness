-- Pages of the web in a conversation, by a number that is never used for another one. The text of one that was read is the file `web/<number>.md` in the conversation's folder.
-- `links` is a JSON list of addresses. A result that the search service does not allow to be stored has an empty address, title and snippet until it is read.
CREATE TABLE web_pages (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, number INTEGER NOT NULL,
  address TEXT NOT NULL, final_address TEXT NOT NULL, origin TEXT NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL, snippet TEXT NOT NULL, date TEXT,
  problem TEXT NOT NULL, characters BIGINT NOT NULL, hash TEXT NOT NULL, links TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (conversation_id, number));
