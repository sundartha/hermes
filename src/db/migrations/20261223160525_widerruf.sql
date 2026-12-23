SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS widerruf (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  eingegangen_at TIMESTAMPTZ NOT NULL,
  name TEXT NOT NULL,
  vertrag TEXT NOT NULL,
  email TEXT NOT NULL,
  sprache TEXT NOT NULL,
  zustellung_ab TIMESTAMPTZ NOT NULL,
  bestaetigt_at TIMESTAMPTZ,
  gemeldet_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS widerruf_adresse_idx ON widerruf (lower(email), eingegangen_at);
