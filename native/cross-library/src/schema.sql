-- Tree queries must not load the Markdown or any recovery text.
CREATE TABLE documents (
    position INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    parent_id TEXT REFERENCES documents(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    modified_ms INTEGER NOT NULL,
    size INTEGER NOT NULL CHECK(size >= 0),
    has_draft INTEGER NOT NULL DEFAULT 0 CHECK(has_draft IN (0, 1))
) STRICT;
CREATE INDEX library_children ON documents(parent_id, position);
CREATE TABLE bodies (
    id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    draft TEXT,
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    version INTEGER NOT NULL DEFAULT 1 CHECK(version >= revision)
) STRICT;
