-- What the agent keeps between sessions (notes.save / notes.search tools).
-- `digest` is the SHA-256 of `text`, so saving the same note twice keeps one row.
CREATE TABLE notes (
    id INTEGER PRIMARY KEY,
    digest TEXT NOT NULL UNIQUE,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
) STRICT;
