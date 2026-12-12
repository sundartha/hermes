import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState, seedCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";

const DOMESTIC_TO = "+4915112345678";
const TAKT_MS = 15000;
const FRISTEN_TAKT_MS = 40;
const MAX_DAUER_S = 180;
const ZEITGRENZE_MS = 120_000;
const TERMINALISIERUNG_ABGELEHNT = "Terminalisierung von kaputt abgelehnt";
const LANG_VERGANGEN = "2020-01-01T00:00:00.000Z";
const KURZE_HOECHSTDAUER_S = 60;
const SPERRFUNKTION_SQL = `CREATE FUNCTION terminalisierung_gesperrt() RETURNS trigger AS $$ BEGIN
  IF OLD.id = 'kaputt' AND NEW.status IS DISTINCT FROM OLD.status THEN RAISE EXCEPTION '${TERMINALISIERUNG_ABGELEHNT}'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql`;
const SPERRTRIGGER_SQL =
  "CREATE TRIGGER terminalisierung_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION terminalisierung_gesperrt()";
const ABGELAUFENEN_ANRUF_EINFUEGEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, from_e164, to_e164, goal, language,
    max_duration_s, status, started_at, answered_at, provider)
  VALUES ('kaputt', $1, '', 'outbound', '+15005550006', $2, 'Testziel', 'de', $3, 'active', $4, $4, 'telnyx')
  RETURNING id`;

function aktiverAnruf(id, overrides = {}) {
  return seedCall({
    id,
    direction: "outbound",
    to: DOMESTIC_TO,
    status: "active",
    answeredAt: new Date(Date.now() - 10_000).toISOString(),
    endedAt: null,
    maxDurationS: MAX_DAUER_S,
    ...overrides,
  });
}

test("Boot ohne Neuaufbau: nur der abgelaufene Anruf wird vom Fristen-Lauf beendet, laufende bleiben und das Betriebslog meldet keinen Neuaufbau", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { BUDGET_WATCHDOG_INTERVAL_MS: String(TAKT_MS), FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
    seed: seedState({
      calls: [
        aktiverAnruf("live1"),
        aktiverAnruf("live2"),
        aktiverAnruf("abgelaufen", { answeredAt: "2020-01-01T00:00:00.000Z", startedAt: "2020-01-01T00:00:00.000Z" }),
      ],
    }),
  });
  try {
    const stand = await srv.warteBis(t, async () => {
      const state = await srv.leseSpeicher();
      return state.calls.find((anruf) => anruf.id === "abgelaufen")?.status === "failed" && state;
    });
    assert.deepEqual(
      stand.calls.filter((anruf) => anruf.status === "active").map((anruf) => anruf.id),
      ["live1", "live2"],
    );
    assert.doesNotMatch(srv.stdout, /Boot-Re-Arm der Geld-Wache|\[rearm\]/);
  } finally {
    await srv.stop();
  }
});

test("scheitert die Terminalisierung eines Anrufs, steht die Fehlermeldung im Betriebslog", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) },
    seed: seedState({ calls: [] }),
  });
  try {
    await srv.sql(SPERRFUNKTION_SQL);
    await srv.sql(SPERRTRIGGER_SQL);
    const eingefuegt = await srv.sql(ABGELAUFENEN_ANRUF_EINFUEGEN_SQL, [
      BOOTSTRAP_TENANT_ID,
      DOMESTIC_TO,
      KURZE_HOECHSTDAUER_S,
      LANG_VERGANGEN,
    ]);
    assert.deepEqual(eingefuegt.rows, [{ id: "kaputt" }], "der abgelaufene aktive Anruf kaputt steht in der Datenbank");
    await srv.warteBis(t, () => /\[max-duration\] Terminalisierung fehlgeschlagen: Terminalisierung von kaputt abgelehnt/.test(srv.stdout));
  } finally {
    await srv.stop();
  }
});
