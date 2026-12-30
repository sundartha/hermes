import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const WENIGE_KUNDEN = 10;
const VIELE_KUNDEN = 500;
const KUNDEN_SQL = [
  "INSERT INTO tenant (id, status) SELECT 't_start_' || n, 'active' FROM generate_series(1, $1::int) n",
  `INSERT INTO number (id, tenant_id, e164, provider, status, country)
    SELECT 'num_start_' || n, 't_start_' || n, '+1212' || (5550000 + n), 'telnyx', 'active', 'US' FROM generate_series(1, $1::int) n`,
  `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
    SELECT 'call_start_' || n, 't_start_' || n, 'tok_start_' || n, 'inbound', 'completed', now()::text, now()::text FROM generate_series(1, $1::int) n`,
];

async function abfragenBeimStart(kundenzahl) {
  const srv = await starteHermesAufTestdatenbank({ vorStart: KUNDEN_SQL.map((text) => ({ text, werte: [kundenzahl] })) });
  try {
    const { rows } = await srv.sql("SELECT count(*)::int AS anzahl FROM call WHERE id LIKE 'call_start_%'");
    assert.equal(rows[0].anzahl, kundenzahl, "Ausgangslage: die Kunden stehen mit Nummer und Anruf in der Datenbank");
    return srv.startabfragen;
  } finally {
    await srv.stop();
  }
}

test("Hermes stellt beim Start mit 500 Kunden genau so viele Datenbankabfragen wie mit 10 Kunden, bis der Server Anfragen annimmt", async () => {
  const wenige = await abfragenBeimStart(WENIGE_KUNDEN);
  const viele = await abfragenBeimStart(VIELE_KUNDEN);

  assert.ok(wenige > 0, "Ausgangslage: die Abfragen des Starts werden gezaehlt");
  assert.equal(viele, wenige, `Abfragen beim Start: ${wenige} bei ${WENIGE_KUNDEN} Kunden, ${viele} bei ${VIELE_KUNDEN} Kunden`);
});
