import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState } from "../helpers.js";
import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const ABGELAUFENE_ANRUFE_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, from_e164, to_e164, goal, language,
    max_duration_s, status, started_at, answered_at, provider)
  SELECT id, $1, id, 'outbound', '+15005550006', '+4915112345678', 'Testziel', 'de', 60, 'active', abgehoben, abgehoben, 'telnyx'
  FROM (VALUES ('a_davor', '2020-01-01T00:00:00.000Z'), ('b_kaputt', '2020-01-02T00:00:00.000Z'), ('c_danach', '2020-01-03T00:00:00.000Z')) AS neu(id, abgehoben)`;
const STATUS_SQL = "SELECT id, status FROM call ORDER BY id";

test("Laesst sich das Ende eines Anrufs nicht speichern, bleibt er aktiv, und Hermes beendet im selben Lauf die uebrigen Anrufe, deren Hoechstdauer vorbei ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ seed: seedState({ calls: [] }) });
  try {
    await srv.hintergrund.anhalten();
    const stoerung = await stoereDatenbank(t, srv.sql, speichernDesEndes("b_kaputt"));
    await srv.sql(ABGELAUFENE_ANRUFE_SQL, [BOOTSTRAP_TENANT_ID]);

    await srv.hintergrund.starte("fristen");

    const { rows } = await srv.sql(STATUS_SQL);
    await stoerung.beheben();
    assert.deepEqual(rows, [
      { id: "a_davor", status: "failed" },
      { id: "b_kaputt", status: "active" },
      { id: "c_danach", status: "failed" },
    ]);
  } finally {
    await srv.stop();
  }
});
