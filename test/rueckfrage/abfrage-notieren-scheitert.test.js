import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const ZEITGRENZE_MS = 120_000;
const MS_JE_S = 1000;
const CALL_ID = "call_8827_abfrage";
const FRAGE = "Darf ich einen Termin am Dienstag zusagen?";
const EREIGNIS = "c0";
const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  CONSULT_OPEN_MS: "600000",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
});
const SPALTE_WEG = "ALTER TABLE call RENAME COLUMN consult_polled_at_ms TO consult_polled_at_ms_weg";
const SPALTE_ZURUECK = "ALTER TABLE call RENAME COLUMN consult_polled_at_ms_weg TO consult_polled_at_ms";
const ABFRAGE_SQL = "SELECT consult_polled_at_ms::bigint AS abfrage FROM call WHERE id = $1";

async function abfrageZeitpunkt(srv) {
  const { rows } = await srv.sql(ABFRAGE_SQL, [CALL_ID]);
  return Number(rows[0].abfrage);
}

const vorSekunden = (sekunden) => new Date((nowSeconds() - sekunden) * MS_JE_S).toISOString();

async function mitOffenerRueckfrage(lauf) {
  const srv = await starteHermesAufTestdatenbank({
    env: UMGEBUNG,
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
      calls: [seedCall({ id: CALL_ID, status: "active", direction: "outbound", maxDurationS: 600, answeredAt: vorSekunden(30) })],
    }),
  });
  try {
    const offen = { id: EREIGNIS, seq: 0, questions: [FRAGE], status: "open", askedAt: vorSekunden(10), answeredAt: null, answeredFacts: 0 };
    const { rows } = await srv.sql("UPDATE call SET consults = $1::jsonb WHERE id = $2 RETURNING id", [JSON.stringify([offen]), CALL_ID]);
    assert.equal(rows.length, 1, "Vorbedingung: der laufende Anruf traegt eine offene Rueckfrage");
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function logBarrier(t, srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout));
}

test("Scheitert das Festhalten der Rueckfrage-Abfrage, bekommt der Assistent trotzdem die offene Rueckfrage, und das Protokoll nennt Anruf und Mandant", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitOffenerRueckfrage(async (srv) => {
    await srv.sql(SPALTE_WEG);
    let antwort;
    try {
      antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${CALL_ID}/consult`);
    } finally {
      await srv.sql(SPALTE_ZURUECK);
    }

    assert.equal(antwort.status, HTTP_OK, "der Assistent des Kunden bekommt seine Antwort");
    const ereignis = await antwort.json();
    assert.equal(ereignis.event, "consult", JSON.stringify(ereignis));
    assert.deepEqual(ereignis.questions, [FRAGE]);
    assert.equal(await abfrageZeitpunkt(srv), 0, "die gescheiterte Abfrage ist nicht festgehalten");

    await logBarrier(t, srv);
    const zeilen = srv.stdout.split("\n").filter((zeile) => zeile.includes(`anruf=${CALL_ID}`) && zeile.includes(`mandant=${BOOTSTRAP_TENANT_ID}`));
    assert.equal(zeilen.length, 1, `genau eine Zeile nennt den Fehler mit Anruf und Mandant, Ausgabe:\n${srv.stdout}`);
    assert.ok(!srv.stdout.includes(FRAGE), "kein Gespraechsinhalt im Protokoll");
  });
});

test("Gelingt das Festhalten der Rueckfrage-Abfrage, steht der Zeitpunkt am Anruf und nichts im Fehlerprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitOffenerRueckfrage(async (srv) => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${CALL_ID}/consult`);

    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).event, "consult");
    assert.ok((await abfrageZeitpunkt(srv)) > 0, "die Abfrage ist festgehalten");
    await logBarrier(t, srv);
    assert.ok(!srv.stdout.includes(`anruf=${CALL_ID}`), `keine Fehlerzeile zur Abfrage:\n${srv.stdout}`);
  });
});
