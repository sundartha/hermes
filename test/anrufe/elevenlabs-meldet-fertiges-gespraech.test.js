import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS, ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { gespraechGemeldet, sendeMeldung, signaturkopf } from "./elevenlabs-meldung-senden.js";
import { FERTIG, GESCHEITERT, LAEUFT_NOCH, OHNE_GESPROCHENE_ZEILE, ZUSAMMENFASSUNG, begruessung, folgenVon, letzteZeile } from "./gespraech-nach-auflegen.js";
import {
  SEKUNDE_MS,
  aufgelegt, eingehend, eingehendAufgelegt, endeVon, endstatus, ergebnisVon, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, legeAuf, starteWelt, verbunden,
} from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const TAKT_STEHT_STILL_MS = "600000";
const WARTEZEIT_MS = 600 * SEKUNDE_MS;
const ZWEI_MB = 2_000_000;
const FUENF_MB = 5 * 1024 * 1024;
const SIGNATUR_ABGELAUFEN_S = 1_801;

const BETRAG_SQL = `SELECT (SELECT elevenlabs_mikro_usd::float8 FROM anruf_kosten_gesamt WHERE call_id = c.id) AS betrag, c.status FROM call c WHERE c.id = $1`;
const NICHT_ANGENOMMEN_SQL = "UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1";
const RUECKFALL_SQL = "UPDATE call SET el_fallback_at = answered_at::timestamptz WHERE id = $1";

const WARTET_AUF_ERGEBNIS = { status: "completed", kommtNoch: true, zusammenfassung: null, betrag: null, bewertungen: 0, meldungen: 0 };
const ERGEBNIS_DA = { status: "completed", kommtNoch: false, zusammenfassung: ZUSAMMENFASSUNG, betrag: 120_000, bewertungen: 1, meldungen: 1 };

const RICHTUNGEN = [
  { richtung: "ausgehenden", kennung: "aus", lege: verbunden, beende: legeAuf, legeUndBeende: aufgelegt },
  { richtung: "eingehenden", kennung: "ein", lege: eingehend, beende: endstatus, legeUndBeende: eingehendAufgelegt },
];

let welt;

before(async () => {
  welt = await starteWelt({ env: { FRISTEN_TAKT_MS: TAKT_STEHT_STILL_MS, ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS } });
}, START);

after(() => welt?.stop());

const signiert = (rohtext, angaben) => signaturkopf(rohtext, { jetztS: Math.floor(welt.jetztMs / SEKUNDE_MS), ...angaben });
const sendeText = (rohtext, kopf = signiert(rohtext)) => sendeMeldung(welt.srv, rohtext, kopf);
const melde = async (meldung) => (await sendeText(JSON.stringify(meldung))).status;

async function standVon(callId) {
  await welt.srv.hintergrund.abwarten();
  const { result_pending: kommtNoch, result_summary: zusammenfassung } = await ergebnisVon(welt, callId);
  const { rows: [{ betrag, status }] } = await welt.srv.sql(BETRAG_SQL, [callId]);
  const { meldungen } = await folgenVon(welt.srv.sql, callId);
  return { status, kommtNoch, zusammenfassung, betrag, bewertungen: welt.modell.aufrufe(callId).length, meldungen: meldungen.length };
}

const laufenderAnruf = async (callId) => ({ ...(await endeVon(welt, callId)), ...(await folgenVon(welt.srv.sql, callId)), bewertungen: welt.modell.aufrufe(callId).length });

const mitTurnAngaben = (callId) => {
  const { status, rumpf } = FERTIG(callId);
  const angaben = { conversation_turn_metrics: { notiz: "x".repeat(ZWEI_MB / rumpf.transcript.length) } };
  return { status, rumpf: { ...rumpf, transcript: rumpf.transcript.map((zeile) => ({ ...zeile, ...angaben })) } };
};

for (const { richtung, kennung, legeUndBeende } of RICHTUNGEN)
  test(`Meldet ElevenLabs das fertige Gespräch eines ${richtung} Anrufs nach dem Auflegen, stehen Ergebnis, Betrag und Benachrichtigung sofort da, ohne Takt und ohne Abruf bei ElevenLabs`, GRENZE, async (t) => {
    const id = await legeUndBeende(welt, `call_gemeldet_${kennung}`);

    assert.equal(await melde(gespraechGemeldet(id)), 200);

    assert.deepEqual(await standVon(id), ERGEBNIS_DA);
    await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
    assert.equal(welt.anbieter.gefragt(id), 0, "Abrufe bei ElevenLabs");
  });

for (const { richtung, kennung, lege, beende } of RICHTUNGEN)
  test(`Kommt die Meldung, während Hermes den ${richtung} Anruf noch für laufend hält, bekommt ElevenLabs 503 und nichts ändert sich; nach dem Auflegen ergibt die wiederholte Meldung das Ergebnis`, GRENZE, async () => {
    const id = await lege(welt, `call_laeuft_noch_${kennung}`);
    const vorher = await laufenderAnruf(id);
    assert.deepEqual([vorher.status, vorher.zeilen], ["active", 1], "Vorbedingung: der Anruf läuft, gespeichert ist die Begrüßung");

    assert.equal(await melde(gespraechGemeldet(id)), 503);
    assert.deepEqual(await laufenderAnruf(id), vorher);

    await beende(welt, id);
    assert.equal(await melde(gespraechGemeldet(id)), 200);
    assert.deepEqual(await standVon(id), ERGEBNIS_DA);
  });

test("Eine Meldung zu einem unbekannten Gespräch bekommt 200", GRENZE, async () => {
  assert.equal(await melde(gespraechGemeldet("call_gibt_es_nicht")), 200);
});

for (const { fall, id, vorherSql } of [
  { fall: "den niemand angenommen hat", id: "call_nicht_angenommen", vorherSql: NICHT_ANGENOMMEN_SQL },
  { fall: "der auf die andere Sprachtechnik zurückfiel", id: "call_rueckfall", vorherSql: RUECKFALL_SQL },
])
  test(`Eine Meldung zu einem Anruf, ${fall}, bekommt 200 und ändert nichts`, GRENZE, async () => {
    await verbunden(welt, id);
    await welt.srv.sql(vorherSql, [id]);
    await legeAuf(welt, id);
    const vorher = await standVon(id);
    assert.equal(vorher.kommtNoch, false, "Vorbedingung: der Anruf erwartet kein Ergebnis");

    assert.equal(await melde(gespraechGemeldet(id)), 200);

    assert.deepEqual(await standVon(id), vorher);
  });

test("Kommt dieselbe Meldung nach dem Ergebnis noch einmal, bekommt sie 200, und es bleibt bei einem Ergebnis, einem Betrag und einer Benachrichtigung", GRENZE, async () => {
  const id = await aufgelegt(welt, "call_zweimal_nacheinander");

  assert.equal(await melde(gespraechGemeldet(id)), 200);
  assert.equal(await melde(gespraechGemeldet(id)), 200);

  assert.deepEqual(await standVon(id), ERGEBNIS_DA);
});

for (const { fall, id, antwort } of [
  { fall: "ein gescheitertes Gespräch", id: "call_gescheitert", antwort: GESCHEITERT },
  { fall: "ein Gespräch ohne gesprochene Zeile", id: "call_ohne_zeile", antwort: OHNE_GESPROCHENE_ZEILE },
])
  test(`Meldet ElevenLabs ${fall}, sagt get_call_result ohne Bewertung, dass keine Auswertung möglich ist; eine spätere Meldung ändert das nicht`, GRENZE, async (t) => {
    await aufgelegt(welt, id);

    assert.equal(await melde(gespraechGemeldet(id, antwort)), 200);
    assert.equal((await standVon(id)).kommtNoch, false, "das Ergebnis steht mit der Meldung fest");
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });

    assert.equal(await melde(gespraechGemeldet(id)), 200);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
  });

for (const { fall, id, stoerung } of [
  { fall: "der Anruf nicht lesbar", id: "call_nicht_lesbar", stoerung: { tabelle: "call", bei: "lesen", wenn: "gelesen.id = 'call_nicht_lesbar'" } },
  { fall: "das Gespräch nicht speicherbar", id: "call_zeilen_nicht_speicherbar", stoerung: { tabelle: "transcript_segment", bei: "INSERT", wenn: "NEW.call_id = 'call_zeilen_nicht_speicherbar'" } },
  { fall: "nur der Betrag nicht speicherbar", id: "call_betrag_nicht_speicherbar", stoerung: { tabelle: "anruf_kosten", bei: "INSERT", wenn: "NEW.call_id = 'call_betrag_nicht_speicherbar'" } },
])
  test(`Ist ${fall}, bekommt ElevenLabs 503, und die wiederholte Meldung ergibt sofort das vollständige Ergebnis`, GRENZE, async (t) => {
    await aufgelegt(welt, id);
    const ausfall = await stoereDatenbank(t, welt.srv.sql, stoerung);
    assert.equal(await melde(gespraechGemeldet(id)), 503);
    await ausfall.beheben();
    assert.deepEqual(await standVon(id), WARTET_AUF_ERGEBNIS);

    assert.equal(await melde(gespraechGemeldet(id)), 200);

    assert.deepEqual(await standVon(id), ERGEBNIS_DA);
    await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  });

test("Lässt sich nach Ablauf der Wartezeit nur der Betrag nicht speichern, bekommt ElevenLabs 200, und der Kunde bekommt sein Ergebnis trotzdem", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_betrag_nach_wartezeit");
  await stoereDatenbank(t, welt.srv.sql, { tabelle: "anruf_kosten", bei: "INSERT", wenn: `NEW.call_id = '${id}'` });
  await welt.vergehen(WARTEZEIT_MS);

  assert.equal(await melde(gespraechGemeldet(id)), 200);

  assert.deepEqual(await standVon(id), { ...ERGEBNIS_DA, betrag: null });
});

test("Eine 2 MB große Meldung ergibt das Ergebnis aus dem ganzen Gespräch", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_zwei_mb");

  assert.equal(await melde(gespraechGemeldet(id, mitTurnAngaben)), 200);

  assert.deepEqual(await standVon(id), ERGEBNIS_DA);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("Eine Meldung über 5 MB bekommt 413", GRENZE, async () => {
  assert.equal((await sendeText("x".repeat(FUENF_MB + 1))).status, 413);
});

const grosseMeldung = (callId) => JSON.stringify(gespraechGemeldet(callId, mitTurnAngaben));
for (const { fall, id, rohtext, kopf } of [
  { fall: "mit falscher Signatur", id: "call_falsch_signiert", rohtext: grosseMeldung, kopf: (text) => signiert(text, { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS }) },
  { fall: "mit falscher Signatur und ungültigem JSON", id: "call_falsch_signiert_kein_json", rohtext: () => "x".repeat(ZWEI_MB), kopf: (text) => signiert(text, { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS }) },
  { fall: "ohne Signatur", id: "call_ohne_signatur", rohtext: grosseMeldung, kopf: () => null },
  { fall: "mit abgelaufener Signatur", id: "call_signatur_abgelaufen", rohtext: grosseMeldung, kopf: (text) => signiert(text, { alterS: SIGNATUR_ABGELAUFEN_S }) },
])
  test(`Eine 2 MB große Meldung ${fall} bekommt 403, bevor Hermes sie auswertet, und nichts ändert sich`, GRENZE, async () => {
    await aufgelegt(welt, id);
    const text = rohtext(id);

    const { status, koerper } = await sendeText(text, kopf(text));

    assert.deepEqual({ status, fehler: JSON.parse(koerper).error }, { status: 403, fehler: "invalid_signature" });
    assert.deepEqual(await standVon(id), WARTET_AUF_ERGEBNIS);
  });

for (const { fall, id, rohtext } of [
  { fall: "mit ungültigem JSON", id: "call_kein_json", rohtext: () => "kein JSON" },
  { fall: "ohne Gespräch", id: "call_ohne_gespraech", rohtext: () => JSON.stringify({ type: "post_call_transcription" }) },
  { fall: "mit einem noch nicht fertigen Gespräch", id: "call_nicht_fertig", rohtext: (callId) => JSON.stringify(gespraechGemeldet(callId, LAEUFT_NOCH)) },
])
  test(`Eine gültig signierte Meldung ${fall} bekommt 200, und Hermes wartet weiter auf das Ergebnis`, GRENZE, async () => {
    await aufgelegt(welt, id);

    assert.equal((await sendeText(rohtext(id))).status, 200);

    assert.deepEqual(await standVon(id), WARTET_AUF_ERGEBNIS);
  });

const FEHLER_NENNT_ZEILE_SQL = `CREATE FUNCTION fehler_nennt_zeile() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'nicht gespeichert: %', NEW.text; END $$`;
const FEHLER_NENNT_ZEILE_AUSLOESER_SQL = `CREATE TRIGGER fehler_nennt_zeile BEFORE INSERT ON transcript_segment FOR EACH ROW WHEN (NEW.call_id = 'call_protokoll') EXECUTE FUNCTION fehler_nennt_zeile()`;
const FEHLER_NENNT_ZEILE_WEG_SQL = "DROP FUNCTION IF EXISTS fehler_nennt_zeile() CASCADE";

test("Kein Wort aus dem Gespräch steht im Protokoll, weder bei Ablehnung, laufendem Anruf, ungültigem JSON und Speicherfehler noch beim Ergebnis", GRENZE, async (t) => {
  const id = await verbunden(welt, "call_protokoll");
  const meldung = JSON.stringify(gespraechGemeldet(id));
  const antworten = [];
  const sende = async (rohtext, kopf) => antworten.push((await sendeText(rohtext, kopf)).status);

  await sende(meldung, signiert(meldung, { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS }));
  await sende(meldung);
  await sende("Geheimwort");
  await legeAuf(welt, id);
  t.after(() => welt.srv.sql(FEHLER_NENNT_ZEILE_WEG_SQL));
  await welt.srv.sql(FEHLER_NENNT_ZEILE_SQL);
  await welt.srv.sql(FEHLER_NENNT_ZEILE_AUSLOESER_SQL);
  await sende(meldung);
  await welt.srv.sql(FEHLER_NENNT_ZEILE_WEG_SQL);
  await sende(meldung);

  assert.deepEqual(antworten, [403, 503, 200, 503, 200]);
  assert.deepEqual(await standVon(id), ERGEBNIS_DA);
  const ausDemGespraech = [begruessung(id), "Dienstag um 14 Uhr passt gut.", letzteZeile(id), "Geheimwort"];
  assert.deepEqual(ausDemGespraech.filter((text) => welt.srv.stdout.includes(text)), []);
});
