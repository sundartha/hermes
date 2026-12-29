SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS kundenwunsch (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  eingegangen_at TIMESTAMPTZ NOT NULL,
  wunsch TEXT NOT NULL,
  email TEXT,
  sprache TEXT NOT NULL
);
