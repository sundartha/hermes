import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, neueAnrufNummer, starteAttrappe } from "./el-bein-attrappe.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { ABRECHNUNG_SQL, EL_BEIN_SQL, GEWAEHLT_SQL, HTTP_OK, bisWartende, istVerarbeitet, wartenAuf } from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const ANRUFZEILE_SPERREN_SQL = "SELECT 1 FROM call WHERE id = $1 FOR UPDATE";
const ENDE_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const AUFLEGEN = /^\/v2\/calls\/([^/]+)\/actions\/hangup$/;

function schranke(ereignisse) {
  const stand = { angekommen: null };
  const offen = new Promise((oeffne) => (stand.oeffne = oeffne));
  stand.warte = (callId = true) => {
    stand.angekommen = callId;
    ereignisse.emit("aenderung");
    return offen;
  };
  return stand;
}

const auflegenJeBein = (pfade) => {
  const zaehler = {};
  for (const [, bein] of pfade.map((pfad) => AUFLEGEN.exec(pfad)).filter(Boolean)) zaehler[bein] = (zaehler[bein] ?? 0) + 1;
  return zaehler;
};

async function brecheAb(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return { status: antwort.status, koerper: await antwort.json() };
}

async function mitLaufenderElWahl(t, { angerufenerBekannt }, lauf) {
  const ereignisse = new EventEmitter();
  const elAntwort = schranke(ereignisse);
  const wahlAntwort = schranke(ereignisse);
  if (angerufenerBekannt) wahlAntwort.oeffne();
  const attrappe = await starteAttrappe(() => elAntwort.warte(), null, wahlAntwort.warte);
  t.after(() => attrappe.close());
  const signer = makeTelnyxSigner();
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
  };
  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, sql, db, aenderungen }) => {
    const warten = wartenAuf([ereignisse, aenderungen, a.ereignisse, b.ereignisse]);
    const sperren = await sperrAenderungen(t, db.adresse);
    const start = legeAnruf(a, neueAnrufNummer(0));
    try {
      const callId = await warten(t, () => wahlAntwort.angekommen);
      if (angerufenerBekannt) await warten(t, async () => (await sql(GEWAEHLT_SQL, [callId])).rows[0]?.call_control_id === calleeVon(callId));
      assert.equal((await hebeAb(b, signer, callId)).status, HTTP_OK);
      await warten(t, () => elAntwort.angekommen);
      await lauf({ a, b, sql, sperren, callId, elAntwort, warten, pfade: attrappe.pfade });
    } finally {
      elAntwort.oeffne();
      wahlAntwort.oeffne();
      await start;
    }
  });
}

async function speichereInReihenfolge(t, { a, sql, sperren, callId, elAntwort }, { kennungZuerst }) {
  let abbruch;
  const kennungSpeichern = () => elAntwort.oeffne();
  const abbrechen = () => (abbruch = brecheAb(a, callId));
  const schritte = kennungZuerst ? [kennungSpeichern, abbrechen] : [abbrechen, kennungSpeichern];
  await sql("BEGIN");
  try {
    await sql(ANRUFZEILE_SPERREN_SQL, [callId]);
    for (const [index, schritt] of schritte.entries()) {
      schritt();
      await bisWartende(t, { sperren }, index + 1);
    }
  } finally {
    await sql("COMMIT");
  }
  return abbruch;
}

async function bisAllesVerarbeitet(t, { b, sql, callId, warten }) {
  await warten(t, () => istVerarbeitet(b, callId, "abgehoben"));
  await warten(t, async () => Boolean((await sql(ABRECHNUNG_SQL, [callId])).rows[0].billed_at));
  assert.equal((await sql(EL_BEIN_SQL, [callId])).rows[0].el_call_control_id, elVon(callId), "Testaufbau: die Kennung der ElevenLabs-Leitung ist gespeichert");
}

const REIHENFOLGEN = [
  { name: "speichert Hermes die ElevenLabs-Leitung kurz vor dem Ende", kennungZuerst: true },
  { name: "speichert Hermes die ElevenLabs-Leitung kurz nach dem Ende", kennungZuerst: false },
];

for (const { name, kennungZuerst } of REIHENFOLGEN) {
  test(`8779: bricht der Kunde ab, waehrend Hermes ElevenLabs waehlt, und ${name}, wird jede der zwei Leitungen genau einmal aufgelegt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return;
    await mitLaufenderElWahl(t, { angerufenerBekannt: true }, async (lage) => {
      const { sql, callId, pfade } = lage;
      const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst });
      await bisAllesVerarbeitet(t, lage);
      assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1, [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
      assert.deepEqual(antwort, { status: HTTP_OK, koerper: { status: "cancelled" } });
      assert.deepEqual((await sql(ENDE_SQL, [callId])).rows, [{ status: "cancelled", failure_reason: null }]);
    });
  });
}

test("8779: kennt Hermes beim Abbruch noch keine Leitung und wird die zu ElevenLabs kurz vor dem Ende gespeichert, wird sie einmal aufgelegt und der Kunde bekommt einen bestaetigten Abbruch", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufenderElWahl(t, { angerufenerBekannt: false }, async (lage) => {
    const { sql, callId, pfade } = lage;
    assert.deepEqual((await sql(GEWAEHLT_SQL, [callId])).rows, [{ call_control_id: null }], "Testaufbau: die Leitung zum Angerufenen ist noch nicht gespeichert");
    const antwort = await speichereInReihenfolge(t, lage, { kennungZuerst: true });
    await bisAllesVerarbeitet(t, lage);
    assert.equal(auflegenJeBein(pfade)[elVon(callId)] ?? 0, 1, "Auflegebefehle an den Anbieter fuer die ElevenLabs-Leitung");
    assert.deepEqual(antwort, { status: HTTP_OK, koerper: { status: "cancelled" } });
  });
});
