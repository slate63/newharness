-- What a person agreed to, with the SHA-256 of exactly what was shown. Another hash means off, until they agree again.
CREATE TABLE agreements (kind TEXT NOT NULL, subject TEXT NOT NULL, hash TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (kind, subject));
