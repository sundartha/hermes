import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { warteBis } from "../pg-helpers.js";
import { calleeVon, elVon, hebeAb, makeTelnyxSigner, neueAnrufNummer, setzeVorAuflegenHaken, starteAnruf, starteAttrappe } from "./el-bein-attrappe.js";
import { mitZweiHermesAufPostgres } from "./hermes-mit-postgres.js";
import { ABRECHNUNG_SQL, EL_BEIN_SQL, GEWAEHLT_SQL, HTTP_OK, istVerarbeitet, wartenAuf } from "./vorspann-zwei-instanzen-hilfen.js";

export const ZEITGRENZE_MS = 120_000;
const ANRUFZEILE_SPERREN_SQL = "SELECT 1 FROM call WHERE id = $1 FOR UPDATE";
export const ENDE_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const AUFLEGEN = /^\/v2\/calls\/([^/]+)\/actions\/hangup$/;
const HTTP_ANBIETERFEHLER = 500;
const ZEILENSPERREN = new Set(["transactionid", "tuple"]);

function schranke(ereignisse) {
  const stand = { angekommen: null };
  const offen = new Promise((oeffne) => (stand.oeffne = oeffne));
  stand.warte = (callId = true, res = null) => {
    stand.angekommen = callId;
    stand.res = res;
    ereignisse.emit("aenderung");
    return offen;
  };
  return stand;
}

function lasseWahlScheitern({ res }) {
  res.writeHead(HTTP_ANBIETERFEHLER, { "content-type": "application/json" });
  res.end(JSON.stringify({ errors: [{ detail: "Anbieterfehler" }] }));
}

export const auflegenJeBein = (pfade) => {
  const zaehler = {};
  for (const [, bein] of pfade.map((pfad) => AUFLEGEN.exec(pfad)).filter(Boolean)) zaehler[bein] = (zaehler[bein] ?? 0) + 1;
  return zaehler;
};

export async function mitLaufenderWahl(t, { angerufenerBekannt = true, env: zusatzEnv = {} }, lauf) {
  const ereignisse = new EventEmitter();
  const elAntwort = schranke(ereignisse);
  const wahlAntwort = schranke(ereignisse);
  if (angerufenerBekannt) wahlAntwort.oeffne();
  const attrappe = await starteAttrappe(() => elAntwort.warte(), null, wahlAntwort.warte);
  t.after(() => attrappe.close());
  setzeVorAuflegenHaken(async () => ereignisse.emit("aenderung"));
  const signer = makeTelnyxSigner();
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
    ...zusatzEnv,
  };
  await mitZweiHermesAufPostgres(t, { env }, async ({ a, b, sql, db, aenderungen }) => {
    const warten = wartenAuf([ereignisse, aenderungen, a.ereignisse, b.ereignisse]);
    const sperren = await sperrAenderungen(t, db.adresse);
    const ziel = neueAnrufNummer(0);
    const start = starteAnruf(a, ziel);
    const startScheitert = () => {
      lasseWahlScheitern(wahlAntwort);
      return start;
    };
    try {
      const callId = await warten(t, () => wahlAntwort.angekommen);
      if (angerufenerBekannt) await warten(t, async () => (await sql(GEWAEHLT_SQL, [callId])).rows[0]?.call_control_id === calleeVon(callId));
      await lauf({ a, b, sql, db, aenderungen, sperren, signer, ziel, callId, elAntwort, startScheitert, warten, attrappe, pfade: attrappe.pfade });
    } finally {
      elAntwort.oeffne();
      if (!wahlAntwort.res?.writableEnded) wahlAntwort.oeffne();
      await start;
    }
  });
}

export async function mitLaufenderElWahl(t, optionen, lauf) {
  await mitLaufenderWahl(t, optionen, async (lage) => {
    assert.equal((await hebeAb(lage.b, lage.signer, lage.callId)).status, HTTP_OK);
    await lage.warten(t, () => lage.elAntwort.angekommen);
    await lauf(lage);
  });
}

export async function bisAnZeileWarten(t, sperren, mindestens) {
  await warteBis(t, { quellen: [sperren] }, async () => {
    const wartende = (await sperren.lesen()).sperren.filter(({ locktype }) => ZEILENSPERREN.has(locktype));
    return new Set(wartende.map(({ pid }) => pid)).size >= mindestens;
  });
}

export async function speichereInReihenfolge(t, { sql, sperren, callId, elAntwort }, { kennungZuerst, beende }) {
  let ende;
  const kennungSpeichern = () => elAntwort.oeffne();
  const beenden = () => (ende = beende());
  const schritte = kennungZuerst ? [kennungSpeichern, beenden] : [beenden, kennungSpeichern];
  await sql("BEGIN");
  try {
    await sql(ANRUFZEILE_SPERREN_SQL, [callId]);
    for (const [index, schritt] of schritte.entries()) {
      schritt();
      await bisAnZeileWarten(t, sperren, index + 1);
    }
  } finally {
    await sql("COMMIT");
  }
  return ende;
}

export async function bisAllesVerarbeitet(t, { b, sql, callId, warten }) {
  await warten(t, () => istVerarbeitet(b, callId, "abgehoben"));
  await warten(t, async () => Boolean((await sql(ABRECHNUNG_SQL, [callId])).rows[0].billed_at));
  assert.equal((await sql(EL_BEIN_SQL, [callId])).rows[0].el_call_control_id, elVon(callId), "Testaufbau: die Kennung der ElevenLabs-Leitung ist gespeichert");
}

export const REIHENFOLGEN = [
  { name: "speichert Hermes die ElevenLabs-Leitung kurz vor dem Ende", kennungZuerst: true },
  { name: "speichert Hermes die ElevenLabs-Leitung kurz nach dem Ende", kennungZuerst: false },
];
