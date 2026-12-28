SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS telnyx_preis (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  land TEXT NOT NULL,
  zielvorwahl TEXT NOT NULL,
  herkunft TEXT[] NOT NULL,
  mikro_usd BIGINT NOT NULL CHECK (mikro_usd >= 0),
  genau BOOLEAN NOT NULL
);

CREATE INDEX IF NOT EXISTS telnyx_preis_zielvorwahl_idx ON telnyx_preis (zielvorwahl);

CREATE TABLE IF NOT EXISTS telnyx_preisliste (
  einzige BOOLEAN PRIMARY KEY DEFAULT true CHECK (einzige),
  link TEXT NOT NULL,
  zeilen BIGINT NOT NULL,
  geladen_am TIMESTAMPTZ NOT NULL DEFAULT now(),
  geprueft_am TIMESTAMPTZ NOT NULL DEFAULT now()
);
