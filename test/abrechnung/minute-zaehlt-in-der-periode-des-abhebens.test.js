import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;

const KUNDE = "tenant-periode-abheben";
const IDENTITAET = "sub-periode-abheben";
const KUNDEN_NUMMER = "+4915110000081";
const ZIEL = "+4915199999981";
const ANRUF = "call_periode_abheben";

const PERIODENWECHSEL_VOR_SEKUNDEN = 50;
const ABGEHOBEN_VOR_DEM_WECHSEL_SEKUNDEN = 10;
const GEWAEHLT_VOR_DEM_WECHSEL_SEKUNDEN = ABGEHOBEN_VOR_DEM_WECHSEL_SEKUNDEN + 10;

function periodenwechsel() {
  const sekunden = Math.floor(Date.parse(isoVor(PERIODENWECHSEL_VOR_SEKUNDEN)) / MS_JE_SEKUNDE);
  return { sekunden, ms: sekunden * MS_JE_SEKUNDE };
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
    started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_periode_abheben', 'outbound', 'active', $3, $4, 'Test', $5, $6, 1800, 'telnyx')`;
const ABGERECHNET_SQL = "SELECT billed_at IS NOT NULL AS abgerechnet, answered_at FROM call WHERE id = $1";
const MINUTEN_SQL = "SELECT occurred_at FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

function saat(wechsel) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      {
        id: KUNDE,
        status: "active",
        idpSubject: IDENTITAET,
        ownerName: "Kunde",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: wechsel.sekunden,
      },
    ],
    numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER })],
  });
}

async function anrufZeile(srv) {
  const { rows } = await srv.sql(ABGERECHNET_SQL, [ANRUF]);
  return rows[0];
}

async function aufgelegtNachDemPeriodenwechsel(t, srv, wechsel) {
  const gewaehlt = isoVor(GEWAEHLT_VOR_DEM_WECHSEL_SEKUNDEN, wechsel.ms);
  const abgehoben = isoVor(ABGEHOBEN_VOR_DEM_WECHSEL_SEKUNDEN, wechsel.ms);
  await srv.sql(LAUFENDER_ANRUF_SQL, [ANRUF, KUNDE, KUNDEN_NUMMER, ZIEL, gewaehlt, abgehoben]);
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.warteBis(t, async () => (await anrufZeile(srv))?.abgerechnet);
  return (await anrufZeile(srv)).answered_at;
}

test("Abheben 10 s vor dem Periodenwechsel, Auflegen danach: die gebuchte Minute traegt den Zeitpunkt des Abhebens", { timeout: ZEITGRENZE_MS }, async (t) => {
  const wechsel = periodenwechsel();
  const srv = await starteHermesAufTestdatenbank({ env: { MULTI_TENANT: "true" }, seed: saat(wechsel) });
  try {
    const abgehoben = await aufgelegtNachDemPeriodenwechsel(t, srv, wechsel);
    const minuten = (await srv.sql(MINUTEN_SQL, [ANRUF])).rows;
    assert.equal(minuten.length, 1, "genau eine Buchung voice_minute fuer den Anruf");
    assert.equal(
      new Date(minuten[0].occurred_at).toISOString(),
      new Date(abgehoben).toISOString(),
      "die Minute zaehlt zum Zeitpunkt des Abhebens, nicht zum Zeitpunkt des Auflegens",
    );
  } finally {
    await srv.stop();
  }
});

test("Abheben 10 s vor dem Periodenwechsel, Auflegen danach: die neue Periode beginnt mit vollem Kontingent", { timeout: ZEITGRENZE_MS }, async (t) => {
  const wechsel = periodenwechsel();
  const srv = await starteHermesAufTestdatenbank({ env: { MULTI_TENANT: "true" }, seed: saat(wechsel) });
  try {
    await aufgelegtNachDemPeriodenwechsel(t, srv, wechsel);
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/state`, { headers: { "X-Internal-Identity": IDENTITAET } });
    assert.equal(antwort.status, HTTP_OK);
    const { usage } = await antwort.json();
    assert.equal(usage.planUsagePercent, 0, "die Minute gehoert zur alten Periode, in der neuen ist nichts verbraucht");
  } finally {
    await srv.stop();
  }
});
