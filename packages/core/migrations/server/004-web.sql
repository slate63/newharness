-- How often each person searched the web on a day, as it is in UTC. The searches of removed people stay under the name `removed`.
CREATE TABLE web_use (user_id TEXT NOT NULL, day TEXT NOT NULL, searches INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day));
