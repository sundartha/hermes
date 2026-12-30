import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { ENV as MIT_RUECKFRAGEN, rundenDerAbfrage } from "../rueckfrage/zusammenfassung-bei-done-anruf.js";
import { FERTIG, GESCHEITERT, LAEUFT_NOCH, VON_SCHUTZREGEL_BEENDET, ZUSAMMENFASSUNG, folgenVon, werkzeug } from "./gespraech-nach-auflegen.js";
import {
  ERSTER_ABRUF_NACH_MS, SEKUNDE_MS,
  aufgelegt, eingehend, endstatus, ergebnisDa, ergebnisVon, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, erwarteNochOffen, wartetAufNaechstenAbruf, legeAuf, starteWelt, verbunden, verbundenOhneZeilen, warte,
} from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const HTTP_OK = 200;
const GRENZE = { timeout: 60_000 };
const ABGEBROCHEN = Object.freeze({ status: "cancelled", grund: null });
const NICHT_ABGESPIELT = "vorspann_nicht_abgespielt";
const EINGESTELLTE_WARTEZEIT_MS = 60 * SEKUNDE_MS;
const KURZ_VOR_DEM_ABRUF_MS = 59 * SEKUNDE_MS;
const HOECHSTENS_WARTEN_MS = 22 * SEKUNDE_MS;
const NOCH_KEINE_ANTWORT_NACH_MS = 15 * SEKUNDE_MS;
const RUNDEN_BIS_ES_WARTET = 3;

const FEHLERGRUND_SQL = "UPDATE call SET failure_reason = $2 WHERE id = $1";
const RUECKFALL_SQL = "UPDATE call SET el_fallback_at = answered_at::timestamptz WHERE id = $1";
const KLINGELT_NOCH_SQL = "UPDATE call SET answered_at = NULL, bridged_at = NULL, elevenlabs_conversation_id = NULL WHERE id = $1";

const isoZeit = (ms) => new Date(ms).toISOString();

const brichAb = ({ srv }, callId) => werkzeug(srv, "cancel_call", { call_id: callId });

async function abgebrochen(welt, callId) {
  await verbunden(welt, callId);
  await brichAb(welt, callId);
  return callId;
}

const gemeldet = (t, welt, callId) =>
  warte(t, welt, { worauf: `Meldung an den Kunden über das Ende von ${callId}`, bis: async () => {
    const folgen = await folgenVon(welt.srv.sql, callId);
    return folgen.meldungen.length > 0 && folgen;
  } });

let welt;

before(async () => {
  welt = await starteWelt({ env: { ...MIT_RUECKFRAGEN, ERGEBNIS_WARTEZEIT_MS: String(EINGESTELLTE_WARTEZEIT_MS) } });
}, START);

after(() => welt?.stop());

test("bricht der Kunde ein laufendes Gespräch ab, gilt es sofort als abgebrochen und wird gemeldet, ohne auf ElevenLabs zu warten; das Ergebnis folgt genau einmal aus dem ganzen Gespräch", GRENZE, async (t) => {
  const id = await verbunden(welt, "call_abgebrochen");
  const elevenLabs = Promise.withResolvers();
  welt.anbieter.gespraechIst(id, () => elevenLabs.promise);
  try {
    await warteAuf(() => "cancel_call antwortet, obwohl ElevenLabs auf die Frage nach dem Gespräch noch nicht geantwortet hat", () => brichAb(welt, id), t.signal);
    const { meldungen, gruende } = await gemeldet(t, welt, id);
    assert.equal(meldungen.length, 1);
    assert.deepEqual(gruende, [null], "die Meldung über den Abbruch urteilt nicht aus der bloßen Begrüßung (menu-only)");
    await erwarteNochOffen(welt, id, { ende: ABGEBROCHEN, meldungen: 1 });
  } finally {
    welt.anbieter.gespraechIst(id, LAEUFT_NOCH);
    elevenLabs.resolve(LAEUFT_NOCH(id));
  }
  await legeAuf(welt, id);
  await wartetAufNaechstenAbruf(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, meldungenVorher: 1 });
  assert.equal((await werkzeug(welt.srv, "get_call_status", { call_id: id })).status, "cancelled");
  assert.deepEqual((await folgenVon(welt.srv.sql, id)).gruende, [null, null]);
});

test("bricht der Kunde ein Gespräch ab und meldet ElevenLabs es danach als gescheitert, bleibt der Anruf abgebrochen, das Transkript wird gelöscht, und es bleibt bei der einen Meldung über den Abbruch", GRENZE, async (t) => {
  const id = await abgebrochen(welt, "call_abgebrochen_dann_gescheitert");
  await gemeldet(t, welt, id);
  await wartetAufNaechstenAbruf(t, welt, id);
  await erwarteNochOffen(welt, id, { ende: ABGEBROCHEN, meldungen: 1 });
  assert.equal((await folgenVon(welt.srv.sql, id)).zeilen, 1, "bis ElevenLabs das Gespräch abgeschlossen hat, bleibt das Transkript für die Auswertung");
  welt.anbieter.gespraechIst(id, GESCHEITERT);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, ende: ABGEBROCHEN, meldungen: 1 });
});

test("endet ein geführtes Gespräch als gescheitert, kommen Meldung und Fehlergrund sofort und das Ergebnis genau einmal, sobald ElevenLabs das Gespräch fertig hat", GRENZE, async (t) => {
  const id = await verbunden(welt, "call_gescheitert_mit_gespraech");
  const ende = { status: "failed", grund: NICHT_ABGESPIELT };
  await welt.srv.sql(FEHLERGRUND_SQL, [id, NICHT_ABGESPIELT]);
  await legeAuf(welt, id);
  assert.equal((await gemeldet(t, welt, id)).meldungen.length, 1);
  await erwarteNochOffen(welt, id, { ende, meldungen: 1 });
  await wartetAufNaechstenAbruf(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, meldungenVorher: 1 });
  const { status, failure_reason: grund } = await werkzeug(welt.srv, "get_call_status", { call_id: id });
  assert.deepEqual({ status, grund }, ende);
});

test("meldet Telnyx die Leitung eines eingehenden Anrufs als gescheitert, nachdem der Sprachagent schon gesprochen hat, gilt der Anruf als regulär beendet, und das Ergebnis folgt aus dem ganzen Gespräch", GRENZE, async (t) => {
  const id = await eingehend(welt, "call_eingehend_mit_gespraech");
  assert.equal(await endstatus(welt, id, { status: "failed" }), HTTP_OK);
  await wartetAufNaechstenAbruf(t, welt, id);
  await erwarteNochOffen(welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

async function beendetVonElevenLabs(id, antwort) {
  await verbunden(welt, id);
  welt.anbieter.gespraechIst(id, antwort);
  await setzeFrist(welt.srv.sql, { callId: id, art: "abfrage", um: isoZeit(welt.jetztMs) });
}

test("beendet die Schutzregel von ElevenLabs das Gespräch, nennt das Ergebnis diesen Grund auch neben der Zusammenfassung", GRENZE, async (t) => {
  const id = "call_schutzregel";
  await beendetVonElevenLabs(id, VON_SCHUTZREGEL_BEENDET);
  await gemeldet(t, welt, id);
  const ergebnis = await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, meldungenVorher: 1 });
  assert.equal(ergebnis.failure_reason, "content-guardrail");
  assert.deepEqual((await folgenVon(welt.srv.sql, id)).gruende, ["content-guardrail", "content-guardrail"]);
});

test("bricht ElevenLabs das Gespräch mit einem Fehler ab, steht der Grund sofort im Ergebnis, ohne Bewertung und mit genau einer Meldung", GRENZE, async (t) => {
  const id = "call_fehler_bei_elevenlabs";
  await beendetVonElevenLabs(id, GESCHEITERT);
  await gemeldet(t, welt, id);
  const ergebnis = await ergebnisDa(t, welt, id);
  assert.equal(ergebnis.failure_reason, "provider-error");
  assert.equal(ergebnis.result_summary, null);
  await warte(t, welt, { worauf: `das Transkript von ${id} ist gelöscht`, bis: async () => (await folgenVon(welt.srv.sql, id)).zeilen === 0 });
  assert.equal(welt.modell.aufrufe(id).length, 0);
  const { meldungen } = await folgenVon(welt.srv.sql, id);
  assert.equal(meldungen.length, 1);
});

for (const { fall, id, vorherSql, beende, status } of [
  { fall: "bricht der Kunde den Anruf ab, bevor jemand abhebt", id: "call_abbruch_beim_klingeln", vorherSql: KLINGELT_NOCH_SQL, beende: brichAb, status: "cancelled" },
  { fall: "hebt niemand ab", id: "call_nie_abgehoben", vorherSql: KLINGELT_NOCH_SQL, beende: legeAuf, status: "failed" },
  { fall: "kam das Gespräch mit dem Sprachagenten nicht zustande", id: "call_rueckfall", vorherSql: RUECKFALL_SQL, beende: legeAuf, status: "failed" },
])
  test(`${fall}, wartet get_call_result auf kein Ergebnis, und der Kunde bekommt sofort genau eine Meldung`, GRENZE, async (t) => {
    await verbunden(welt, id);
    welt.anbieter.gespraechIst(id, FERTIG);
    await welt.srv.sql(vorherSql, [id]);
    await beende(welt, id);
    assert.equal((await gemeldet(t, welt, id)).meldungen.length, 1);
    assert.equal((await werkzeug(welt.srv, "get_call_status", { call_id: id })).status, status);
    const { result_pending: kommtNoch, result_summary: zusammenfassung } = await ergebnisVon(welt, id);
    assert.deepEqual({ kommtNoch, zusammenfassung }, { kommtNoch: false, zusammenfassung: null });
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    assert.equal(welt.modell.aufrufe(id).length, 0);
    const { meldungen, zeilen } = await folgenVon(welt.srv.sql, id);
    assert.deepEqual({ meldungen: meldungen.length, zeilen }, { meldungen: 1, zeilen: 0 });
  });

async function wartetAufErgebnis(t, id) {
  const runden = await rundenDerAbfrage(welt.srv, id);
  const abfrage = werkzeug(welt.srv, "await_call_event", { call_id: id });
  const vorzeitig = abfrage.then((antwort) => assert.fail(`await_call_event muss auf das Ergebnis von ${id} warten, antwortete aber sofort: ${JSON.stringify(antwort)}`));
  await Promise.race([vorzeitig, runden.abwarten(t, RUNDEN_BIS_ES_WARTET)]);
  vorzeitig.catch(() => {});
  return { abfrage, runden };
}

const kern = ({ event, status, result_pending: kommtNoch, result_summary: zusammenfassung }) => ({ event, status, kommtNoch, zusammenfassung });

async function wartetBisZurHaltezeit(t, id) {
  const { abfrage, runden } = await wartetAufErgebnis(t, id);
  await welt.vergehen(NOCH_KEINE_ANTWORT_NACH_MS);
  const bisher = await runden.gezaehlt();
  const zuFrueh = abfrage.then((antwort) => assert.fail(`nach 15 Sekunden darf await_call_event ohne Ergebnis noch nicht antworten: ${JSON.stringify(kern(antwort))}`));
  await Promise.race([zuFrueh, runden.abwarten(t, bisher + RUNDEN_BIS_ES_WARTET)]);
  zuFrueh.catch(() => {});
  await welt.vergehen(HOECHSTENS_WARTEN_MS - NOCH_KEINE_ANTWORT_NACH_MS);
  return kern(await abfrage);
}

test("await_call_event wartet nach dem Auflegen auf das Ergebnis, auch wenn noch keine Zeile des Gesprächs gespeichert ist, und liefert es mit „done“", GRENZE, async (t) => {
  const id = await verbundenOhneZeilen(welt, "call_warten_ohne_zeilen");
  await legeAuf(welt, id);
  await welt.vergehen(KURZ_VOR_DEM_ABRUF_MS);
  const { abfrage } = await wartetAufErgebnis(t, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS - KURZ_VOR_DEM_ABRUF_MS);
  const { event, result_pending: kommtNoch, result_summary: zusammenfassung } = await abfrage;
  assert.deepEqual({ event, kommtNoch, zusammenfassung }, { event: "done", kommtNoch: false, zusammenfassung: ZUSAMMENFASSUNG });
});

for (const { fall, id, beende, status } of [
  { fall: "dem Auflegen", id: "call_warten_nach_auflegen", beende: aufgelegt, status: "completed" },
  { fall: "einem Abbruch mitten im Gespräch", id: "call_warten_nach_abbruch", beende: abgebrochen, status: "cancelled" },
])
  test(`fehlt das Ergebnis nach ${fall} noch, antwortet await_call_event erst nach 22 Sekunden und sagt „evaluating“ statt „done“: beendet, wird noch ausgewertet`, GRENZE, async (t) => {
    await beende(welt, id);
    await wartetAufNaechstenAbruf(t, welt, id);
    assert.deepEqual(await wartetBisZurHaltezeit(t, id), { event: "evaluating", status, kommtNoch: true, zusammenfassung: null });
  });

test("wird das Ergebnis erst fertig, nachdem await_call_event „evaluating“ gemeldet hat, liefert der nächste Aufruf es mit „done“", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_ergebnis_nach_evaluating");
  await wartetAufNaechstenAbruf(t, welt, id);
  assert.equal((await wartetBisZurHaltezeit(t, id)).event, "evaluating");
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  const antwort = kern(await werkzeug(welt.srv, "await_call_event", { call_id: id }));
  assert.deepEqual(antwort, { event: "done", status: "completed", kommtNoch: false, zusammenfassung: ZUSAMMENFASSUNG });
});

test("stellt sich während des Wartens heraus, dass keine Auswertung möglich ist, meldet await_call_event „done“ und verspricht kein Ergebnis mehr", GRENZE, async (t) => {
  const id = await abgebrochen(welt, "call_warten_ohne_auswertung");
  await welt.vergehen(KURZ_VOR_DEM_ABRUF_MS);
  const { abfrage } = await wartetAufErgebnis(t, id);
  welt.anbieter.gespraechIst(id, GESCHEITERT);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS - KURZ_VOR_DEM_ABRUF_MS);
  assert.deepEqual(kern(await abfrage), { event: "done", status: "cancelled", kommtNoch: false, zusammenfassung: null });
});

for (const { fall, id, beende, angaben } of [
  { fall: "ein regulär beendetes", id: "call_kurze_wartezeit", beende: aufgelegt, angaben: {} },
  { fall: "ein abgebrochenes", id: "call_kurze_wartezeit_abgebrochen", beende: abgebrochen, angaben: { ende: ABGEBROCHEN, meldungen: 1 } },
])
  test(`mit ERGEBNIS_WARTEZEIT_MS=60000 wartet Hermes 60 Sekunden, bis ElevenLabs ${fall} Gespräch fertig hat, und sagt dann, dass keine Auswertung möglich ist`, GRENZE, async (t) => {
    await beende(welt, id);
    await wartetAufNaechstenAbruf(t, welt, id);
    await welt.vergehen(KURZ_VOR_DEM_ABRUF_MS);
    await wartetAufNaechstenAbruf(t, welt, id);
    await erwarteNochOffen(welt, id, angaben);
    await welt.vergehen(EINGESTELLTE_WARTEZEIT_MS - KURZ_VOR_DEM_ABRUF_MS);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, ...angaben });
  });
