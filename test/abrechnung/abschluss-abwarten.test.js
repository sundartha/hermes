import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const CALL_ID = "abschluss_abwarten";
const BILLED_MINUTES = 5;
const DOMESTIC_TARIFF_CENTS = 20;
const KEINE_CENT = 0;
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

const seed = () =>
  seedState({
    calls: [
      seedCall({
        id: CALL_ID,
        direction: "outbound",
        to: "+4915112345678",
        from: DOMESTIC_TEST_NUMBER.e164,
        status: "completed",
        answeredAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:05:00.000Z",
      }),
    ],
  });

test("abschlussAbwarten kehrt erst zurueck, wenn die Abrechnung nach /voice/status gebucht ist", async () => {
  const srv = await starteHermesAufPglite({ env: { VOICE_TARIFF_DOMESTIC_CENTS: String(DOMESTIC_TARIFF_CENTS) }, seed: seed() });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${CALL_ID}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(res.status, HTTP_OK);
    await srv.abschlussAbwarten();
    const { calls, usage } = await srv.leseSpeicher();
    assert.ok(calls.find((call) => call.id === CALL_ID).billedAt, "billedAt steht nach dem Abwarten");
    const { rows } = await srv.sql(MINUTEN_SQL, [CALL_ID]);
    assert.deepEqual(rows.map((zeile) => zeile.minuten), [BILLED_MINUTES], "die Sprachminuten sind nach dem Abwarten gebucht");
    assert.equal(usage[BOOTSTRAP_TENANT_ID].costCents, KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
  } finally {
    await srv.stop();
  }
});
