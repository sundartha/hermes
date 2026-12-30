import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { CAP_FAILURE_REASON } from "../../src/anrufe/eingang.ts";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { seedCall } from "../helpers.js";
import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { FERTIG, GESCHEITERT, LAEUFT_NOCH, ZUSAMMENFASSUNG, folgenVon, werkzeug } from "./gespraech-nach-auflegen.js";
import { MINUTE_MS, ZEILE_ANLEGEN_SQL } from "./transkript-lauf-hilfen.js";
import {
  DRITTER_VERSUCH_NACH_MS, ERSTER_ABRUF_NACH_MS, LETZTER_ABRUF_NACH_MS, ZWEITER_VERSUCH_NACH_MS,
  bewertungBegonnen, bewertungGescheitert, eingehend, eingehendAufgelegt, endeVon, endstatus, ergebnisVon, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, erwarteNochOffen, wartetAufNaechstenAbruf, posteingang, starteWelt, verbunden, warte,
} from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const MINUTEN_BIS_ZUM_AUFLEGEN = 2;
const ANRUFER_MIT_ANLIEGEN = ["Ich wollte fragen, ob Sie Donnerstag Zeit haben.", "Bitte rufen Sie mich zurück."];
const ANRUFER_OHNE_ANLIEGEN = ["Hallo?"];
const OHNE_ZUSAMMENFASSUNG = null;
const KUNDE = "t_eingehend_minutengrenze";
const ENDGRUND_MINUTEN_ERSCHOEPFT = "budget-exhausted";
const KUNDE_FREISCHALTEN_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const ZUSAMMENFASSUNGEN_AN_SQL = `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
  VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)
  ON CONFLICT (tenant_id) DO UPDATE SET allow_summaries = true`;
const WIE_NACH_24_STUNDEN_GELOESCHT_SQL = `WITH zeilen AS (DELETE FROM transcript_segment WHERE call_id = $1)
  UPDATE call SET transcript_closed_at = $2 WHERE id = $1`;

const beendetUm = (ms) => ({ status: "completed", grund: null, ende: new Date(ms).toISOString(), minuten: MINUTEN_BIS_ZUM_AUFLEGEN, buchungen: 1 });

async function erwarteErgebnisUndPosteingang(t, welt, angaben) {
  await erwarteErgebnisAusGanzemGespraech(t, welt, angaben);
  assert.deepEqual(await posteingang(welt, angaben.callId), [ZUSAMMENFASSUNG], "check_inbox zeigt das Gespräch genau einmal");
}

async function anruferSagtUndLegtAuf(id, saetze) {
  await eingehend(welt, id);
  for (const satz of saetze) await welt.srv.sql(ZEILE_ANLEGEN_SQL, [id, seedCall().tenantId, "caller", satz, new Date(welt.jetztMs).toISOString()]);
  assert.equal(await endstatus(welt, id), HTTP_OK);
}

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

test("legt der Anrufer auf, bevor ElevenLabs das Gespräch fertig hat, ist der Anruf sofort beendet und bis zum Auflegen gebucht, und bewertet wird noch nichts", GRENZE, async (t) => {
  const id = await eingehendAufgelegt(welt, "call_eingehend_noch_nicht_fertig");
  assert.deepEqual(await endeVon(welt, id), beendetUm(welt.jetztMs));
  await wartetAufNaechstenAbruf(t, welt, id);
  await erwarteNochOffen(welt, id);
  assert.deepEqual(await posteingang(welt, id), [], "im Posteingang steht das Gespräch erst mit seinem Ergebnis");
});

test("hat ElevenLabs ein eingehendes Gespräch erst drei Minuten nach dem Auflegen fertig, entstehen daraus ein Ergebnis, eine Meldung und ein Eintrag im Posteingang; Ende und Minuten bleiben", GRENZE, async (t) => {
  const id = await eingehendAufgelegt(welt, "call_eingehend_fertig_nach_3_min");
  const ende = beendetUm(welt.jetztMs);
  assert.deepEqual(await endeVon(welt, id), ende);
  await wartetAufNaechstenAbruf(t, welt, id);
  await welt.vergehen(3 * MINUTE_MS);
  await wartetAufNaechstenAbruf(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(LETZTER_ABRUF_NACH_MS - 3 * MINUTE_MS);
  await erwarteErgebnisUndPosteingang(t, welt, { callId: id });
  assert.deepEqual(await endeVon(welt, id), ende);
});

for (const { fall, id, nummern } of [
  { fall: "dieselbe Meldung noch einmal", id: "call_eingehend_meldung_wiederholt", nummern: [1, 1] },
  { fall: "eine weitere Meldung über dasselbe Ende", id: "call_eingehend_meldung_zusaetzlich", nummern: [1, 2] },
])
  test(`stellt Telnyx eine Minute nach dem Auflegen ${fall} zu, bleibt es bei einem Ende, einer Buchung und einem Ergebnis`, GRENZE, async (t) => {
    await eingehend(welt, id);
    const ende = beendetUm(welt.jetztMs);
    assert.equal(await endstatus(welt, id, { nummer: nummern[0] }), HTTP_OK);
    assert.deepEqual(await endeVon(welt, id), ende);
    await welt.vergehen(MINUTE_MS);
    assert.equal(await endstatus(welt, id, { nummer: nummern[1] }), HTTP_OK);
    assert.deepEqual(await endeVon(welt, id), ende);
    await wartetAufNaechstenAbruf(t, welt, id);
    welt.anbieter.gespraechIst(id, FERTIG);
    await welt.vergehen(LETZTER_ABRUF_NACH_MS - MINUTE_MS);
    await erwarteErgebnisUndPosteingang(t, welt, { callId: id });
    assert.deepEqual(await endeVon(welt, id), ende);
  });

test("hat ElevenLabs ein eingehendes Gespräch auch 600 Sekunden nach dem Auflegen nicht fertig, bleibt der Anruf regulär beendet, und es ist keine Auswertung möglich", GRENZE, async (t) => {
  const id = await eingehendAufgelegt(welt, "call_eingehend_nie_fertig");
  const ende = beendetUm(welt.jetztMs);
  await wartetAufNaechstenAbruf(t, welt, id);
  await welt.vergehen(LETZTER_ABRUF_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
  assert.deepEqual(await endeVon(welt, id), ende);
});

for (const { fall, id, antwort, vergeht } of [
  { fall: "hat ElevenLabs das Gespräch auch 600 Sekunden nach dem Auflegen nicht fertig", id: "call_eingehend_anliegen_nie_fertig", antwort: LAEUFT_NOCH, vergeht: LETZTER_ABRUF_NACH_MS },
  { fall: "meldet ElevenLabs das Gespräch als gescheitert", id: "call_eingehend_anliegen_gescheitert", antwort: GESCHEITERT, vergeht: ERSTER_ABRUF_NACH_MS },
])
  test(`${fall}, steht ein Anrufer, der sein Anliegen genannt hat, trotzdem genau einmal im Posteingang, ohne Zusammenfassung`, GRENZE, async (t) => {
    await anruferSagtUndLegtAuf(id, ANRUFER_MIT_ANLIEGEN);
    await wartetAufNaechstenAbruf(t, welt, id);
    welt.anbieter.gespraechIst(id, antwort);
    await welt.vergehen(vergeht);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
    assert.deepEqual(await posteingang(welt, id), [OHNE_ZUSAMMENFASSUNG], "sonst erfährt der Kunde nie, dass jemand mit einem Anliegen angerufen hat");
  });

test("hat der Anrufer nur „Hallo?“ gesagt und liefert ElevenLabs kein auswertbares Gespräch, entsteht kein Eintrag im Posteingang", GRENZE, async (t) => {
  const id = "call_eingehend_ohne_anliegen_gescheitert";
  welt.anbieter.gespraechIst(id, GESCHEITERT);
  await anruferSagtUndLegtAuf(id, ANRUFER_OHNE_ANLIEGEN);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
  assert.deepEqual(await posteingang(welt, id), []);
});

test("kann Hermes das Ende eines eingehenden Anrufs nicht speichern, bekommt Telnyx 503; die nächste Zustellung beendet und bucht den Anruf, und das Ergebnis kommt", GRENZE, async (t) => {
  const id = await eingehend(welt, "call_eingehend_ende_nicht_speicherbar");
  const stoerung = await stoereDatenbank(t, welt.srv.sql, speichernDesEndes(id));
  assert.equal(await endstatus(welt, id), HTTP_NICHT_ERREICHBAR, "nur bei einem Fehler stellt Telnyx die Meldung noch einmal zu");
  await stoerung.beheben();
  assert.equal(await endstatus(welt, id), HTTP_OK);
  assert.deepEqual(await endeVon(welt, id), beendetUm(welt.jetztMs));
  await erwarteNochOffen(welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisUndPosteingang(t, welt, { callId: id });
});

test("beendet der Kunde ein eingehendes Gespräch mit cancel_call, ist es sofort beendet, und das Ergebnis kommt, sobald ElevenLabs fertig ist", GRENZE, async (t) => {
  const id = await eingehend(welt, "call_eingehend_vom_kunden_beendet");
  await werkzeug(welt.srv, "cancel_call", { call_id: id });
  const { status, ende, minuten, buchungen } = await endeVon(welt, id);
  assert.deepEqual({ ende, minuten, buchungen }, { ende: new Date(welt.jetztMs).toISOString(), minuten: MINUTEN_BIS_ZUM_AUFLEGEN, buchungen: 1 });
  assert.notEqual(status, "active");
  await wartetAufNaechstenAbruf(t, welt, id);
  assert.equal((await ergebnisVon(welt, id)).result_pending, true);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, meldungenVorher: 1 });
});

test("erreicht ein eingehendes Gespräch seine Höchstdauer, ist es sofort beendet, und das Ergebnis kommt, sobald ElevenLabs fertig ist", GRENZE, async (t) => {
  const id = await eingehend(welt, "call_eingehend_hoechstdauer");
  await welt.vergehen(60 * MINUTE_MS);
  await setzeFrist(welt.srv.sql, { callId: id, art: "hoechstdauer", inZeit: "-1 second" });
  await warte(t, welt, { worauf: `die Höchstdauer beendet ${id}`, bis: async () => (await endeVon(welt, id)).status !== "active" });
  const ende = await endeVon(welt, id);
  assert.deepEqual([ende.status, ende.grund, ende.minuten, ende.buchungen], ["completed", CAP_FAILURE_REASON, 60, 1]);
  await wartetAufNaechstenAbruf(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(LETZTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  assert.deepEqual(await endeVon(welt, id), ende);
});

test("fehlt an einem eingehenden Gespräch die Abhebezeit, weil ihr Speichern scheiterte, kommt das Ergebnis nach dem Auflegen trotzdem", GRENZE, async (t) => {
  const id = await eingehend(welt, "call_eingehend_ohne_abhebezeit");
  await welt.srv.sql("UPDATE call SET answered_at = NULL WHERE id = $1", [id]);
  assert.equal(await endstatus(welt, id), HTTP_OK);
  assert.equal((await endeVon(welt, id)).status, "completed");
  await wartetAufNaechstenAbruf(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisUndPosteingang(t, welt, { callId: id });
});

test("scheitert die Bewertung eines eingehenden Gesprächs, steht der Anruf trotzdem im Posteingang; nach dem dritten Versuch wartet der Kunde nicht länger auf ein Ergebnis, und es bleibt bei einem Eintrag", GRENZE, async (t) => {
  const id = "call_eingehend_bewertung_scheitert";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await eingehendAufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await warte(t, welt, { worauf: `${id} steht im Posteingang`, bis: async () => (await posteingang(welt, id)).length === 1 });
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 3 });
  assert.deepEqual(await posteingang(welt, id), [OHNE_ZUSAMMENFASSUNG]);
});

test("löscht Hermes das Transkript eines eingehenden Gesprächs, während die Bewertung noch läuft, steht der Anrufer mit seinem Anliegen trotzdem genau einmal im Posteingang, ohne Zusammenfassung, und der Kunde wartet nicht länger auf ein Ergebnis", GRENZE, async (t) => {
  const id = "call_eingehend_geloescht_waehrend_bewertung";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.halteFest(id);
  await eingehendAufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });
  await welt.srv.sql(WIE_NACH_24_STUNDEN_GELOESCHT_SQL, [id, new Date(welt.jetztMs).toISOString()]);
  welt.modell.gibFrei();
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 1 });
  assert.deepEqual(await posteingang(welt, id), [OHNE_ZUSAMMENFASSUNG], "sonst erfährt der Kunde nie, dass jemand mit einem Anliegen angerufen hat");
  assert.deepEqual((await folgenVon(welt.srv.sql, id)).aufgaben, [], "aus der verworfenen Bewertung bleibt nichts liegen");
});

test("kann Hermes den Eintrag im Posteingang nicht speichern, geht nichts verloren: Beim nächsten Versuch bekommt der Kunde Ergebnis, Eintrag und Meldung je einmal", GRENZE, async (t) => {
  const id = "call_eingehend_posteingang_gestoert";
  const stoerung = await stoereDatenbank(t, welt.srv.sql, { tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${id}' AND OLD.inbox_entry_at IS NULL AND NEW.inbox_entry_at IS NOT NULL` });
  welt.anbieter.gespraechIst(id, FERTIG);
  await eingehendAufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await warte(t, welt, { worauf: `Hermes will ${id} in den Posteingang legen`, bis: async () => (await stoerung.treffer()) > 0 });
  assert.equal((await ergebnisVon(welt, id)).result_pending, true, "Ergebnis und Eintrag gehören zusammen: Fehlt der Eintrag, ist auch das Ergebnis noch nicht fertig, sonst holt niemand Eintrag und Meldung nach");
  await stoerung.beheben();
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisUndPosteingang(t, welt, { callId: id, modellaufrufe: 2 });
});

for (const { richtung, lege, id } of [
  { richtung: "eingehender", id: "call_eingehend_ohne_gespraech", lege: (callId) => eingehend(welt, callId, { mitGespraech: false }) },
  { richtung: "ausgehender", id: "call_ausgehend_ohne_gespraech", lege: async (callId) => {
    await verbunden(welt, callId);
    await welt.srv.sql("UPDATE call SET elevenlabs_conversation_id = NULL, bridged_at = NULL WHERE id = $1", [callId]);
  } },
])
  test(`endet ein ${richtung} Anruf regulär, ohne dass je ein Gespräch bei ElevenLabs entstand, sagt get_call_result sofort, dass kein Ergebnis mehr kommt`, GRENZE, async () => {
    welt.modell.stoere(id);
    await lege(id);
    assert.equal(await endstatus(welt, id), HTTP_OK);
    assert.equal((await endeVon(welt, id)).status, "completed", "Vorbedingung: der Anruf ist regulär beendet");
    assert.equal((await ergebnisVon(welt, id)).result_pending, false);
  });

test("hat der Kunde Zusammenfassungen abgeschaltet, steht auch ein Anrufer mit Anliegen nicht im Posteingang, und bewertet wird nichts", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false });
  t.after(() => eigene.stop());
  const id = "call_eingehend_ohne_zusammenfassungen";
  eigene.anbieter.gespraechIst(id, FERTIG);
  await eingehendAufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await warte(t, eigene, { worauf: `das Ergebnis von ${id} steht fest`, bis: async () => (await ergebnisVon(eigene, id)).result_pending === false });
  assert.deepEqual(await posteingang(eigene, id), []);
  assert.equal(eigene.modell.aufrufe(id).length, 0);
});

test("startet Hermes nach dem Auflegen eines eingehenden Anrufs neu, entsteht das Ergebnis trotzdem genau einmal", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = await eingehendAufgelegt(eigene, "call_eingehend_neustart");
  const ende = beendetUm(eigene.jetztMs);
  assert.deepEqual(await endeVon(eigene, id), ende);
  await wartetAufNaechstenAbruf(t, eigene, id);
  eigene.srv = await eigene.srv.neustart();
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisUndPosteingang(t, eigene, { callId: id });
  assert.deepEqual(await endeVon(eigene, id), ende);
});

test("sind die Minuten des Kunden verbraucht, endet sein laufendes eingehendes Gespräch sofort, und das Ergebnis kommt, sobald ElevenLabs fertig ist", START, async (t) => {
  const eigene = await starteWelt({
    env: { MULTI_TENANT: "true", MINUTEN_STARTER: "1" },
    weitereMandanten: [{ id: KUNDE, status: "active", idpSubject: "sub-eingehend-minutengrenze", ownerName: "Kunde Minutengrenze", kycLevel: "card", stripePlanSlug: "starter" }],
  });
  t.after(() => eigene.stop());
  await eigene.srv.sql(KUNDE_FREISCHALTEN_SQL, [KUNDE]);
  await eigene.srv.sql(ZUSAMMENFASSUNGEN_AN_SQL, [KUNDE]);
  const id = await eingehend(eigene, "call_eingehend_minutengrenze", { tenantId: KUNDE });

  await warte(t, eigene, { worauf: `die Minutengrenze beendet ${id}`, bis: async () => (await endeVon(eigene, id)).status !== "active" });
  const ende = await endeVon(eigene, id);
  assert.deepEqual([ende.grund, ende.ende, ende.buchungen], [ENDGRUND_MINUTEN_ERSCHOEPFT, new Date(eigene.jetztMs).toISOString(), 1]);
  await wartetAufNaechstenAbruf(t, eigene, id);

  eigene.anbieter.gespraechIst(id, FERTIG);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await warte(t, eigene, { worauf: `Meldung an den Kunden über das Ergebnis von ${id}`, bis: async () => {
    const { meldungen } = await folgenVon(eigene.srv.sql, id);
    return meldungen.some((meldung) => meldung.includes(ZUSAMMENFASSUNG));
  } });
  assert.equal(eigene.modell.aufrufe(id).length, 1);
  assert.deepEqual(await endeVon(eigene, id), ende, "das Ergebnis ändert weder Ende noch Minuten");
});
