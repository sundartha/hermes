import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ABGEHOBEN = "2026-01-01T00:00:00.000Z";
const AUFGELEGT = "2026-01-01T00:04:10.000Z";
const GEBUCHTE_MINUTEN = 5;
const INLANDSTARIF_CENT = 20;
const AUSLANDSTARIF_CENT = 300;
const EINGANGSTARIF_CENT = 5;
const KEINE_CENT = 0;
const INLANDSZIEL = "+4915112345678";
const AUSLANDSZIEL = "+12025550123";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

const TARIF_UMGEBUNG = {
  VOICE_TARIFF_DOMESTIC_CENTS: String(INLANDSTARIF_CENT),
  VOICE_TARIFF_DEFAULT_CENTS: String(AUSLANDSTARIF_CENT),
  VOICE_TARIFF_INBOUND_CENTS: String(EINGANGSTARIF_CENT),
};

const STAND_SQL = `SELECT c.estimated_cost_cents AS schaetzung, c.billed_at IS NOT NULL AS abgerechnet,
  e.quantity::int AS minuten, e.cost_cents::int AS ereignis_cent
  FROM call c LEFT JOIN usage_event e ON e.call_id = c.id AND e.kind = 'voice_minute' WHERE c.id = $1`;

const ANRUFE = [
  { id: "auflegen_eingehend", direction: "inbound", from: INLANDSZIEL },
  { id: "auflegen_inland", direction: "outbound", to: INLANDSZIEL, from: DOMESTIC_TEST_NUMBER.e164 },
  { id: "auflegen_ausland", direction: "outbound", to: AUSLANDSZIEL },
];

const beendeterAnruf = (anruf) => seedCall({ ...anruf, status: "completed", answeredAt: ABGEHOBEN, endedAt: AUFGELEGT });

async function auflegen(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

async function standVon(srv, callId) {
  const { rows } = await srv.sql(STAND_SQL, [callId]);
  return rows[0];
}

const bisAbgerechnet = (t, srv, callId) =>
  srv.warteBis(t, async () => {
    const stand = await standVon(srv, callId);
    return stand.abgerechnet && stand;
  });

test("Beim Auflegen werden in jeder Richtung nur die Minuten ab dem Abheben gebucht, keine Cent-Schätzung, auch wenn Tarife gesetzt sind", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: TARIF_UMGEBUNG, seed: seedState({ calls: ANRUFE.map(beendeterAnruf) }) });
  try {
    for (const anruf of ANRUFE) await auflegen(srv, anruf.id);

    for (const anruf of ANRUFE) {
      const stand = await bisAbgerechnet(t, srv, anruf.id);
      assert.equal(stand.minuten, GEBUCHTE_MINUTEN, `${anruf.id}: 4 min 10 s ab dem Abheben ergeben 5 gebuchte Minuten`);
      assert.equal(stand.schaetzung, null, `${anruf.id}: am Anruf steht keine Cent-Schätzung`);
      assert.equal(stand.ereignis_cent, KEINE_CENT, `${anruf.id}: das Ereignis voice_minute trägt nur die Menge, keine Cent`);
    }
    const { usage } = await srv.leseSpeicher();
    assert.equal(usage[BOOTSTRAP_TENANT_ID].costCents, KEINE_CENT, "die Kosten des Kunden wachsen beim Auflegen nicht um eine Schätzung");
  } finally {
    await srv.stop();
  }
});
