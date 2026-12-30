import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { nowSeconds } from "../helpers.js";
import { FERTIG, GESCHEITERT, NICHT_MEHR_DA, NUR_AGENT, NUR_EINE_ZEILE, OHNE_GESPROCHENE_ZEILE, TEXT_VON_ELEVENLABS, folgenVon, werkzeug } from "./gespraech-nach-auflegen.js";
import { MINUTE_MS, STUNDE_MS, starteMinutenlauf } from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";
import {
  DRITTER_VERSUCH_NACH_MS, ERSTER_ABRUF_NACH_MS, LETZTER_ABRUF_NACH_MS, SEKUNDE_MS, ZWEITER_VERSUCH_NACH_MS,
  aufgelegt, bewertungBegonnen, bewertungGescheitert, ergebnisDa, ergebnisVon, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, erwarteNochOffen, wartetAufNaechstenAbruf, kostenzeilen, legeAuf, minutenlauf, starteWelt, verbundenOhneZeilen, warte,
} from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const KURZ_VOR_DEM_LETZTEN_ABRUF_MS = 590 * SEKUNDE_MS;
const TRANSKRIPT_FRIST_UM_MS = 24 * STUNDE_MS + SEKUNDE_MS;

const AUFGABEN_STOEREN_SQL = `CREATE FUNCTION aufgabe_gestoert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Datenbank gestoert'; END $$`;
const aufgabenStoerenFuerSql = (callId) => `CREATE TRIGGER aufgabe_gestoert BEFORE INSERT ON action_item FOR EACH ROW WHEN (NEW.call_id = '${callId}') EXECUTE FUNCTION aufgabe_gestoert()`;
const AUFGABEN_BEHEBEN_SQL = "DROP FUNCTION IF EXISTS aufgabe_gestoert() CASCADE";
const DRITTER_VERSUCH_BELEGT_SQL = "UPDATE call SET summary_attempts = 3, summary_attempt_at = $2 WHERE id = $1";
const NAECHSTER_TAKT_SQL = "UPDATE anruf_frist SET faellig_um = $2 WHERE call_id = $1 AND art = 'abfrage'";

async function anrufMitErgebnis(t, welt, callId) {
  welt.anbieter.gespraechIst(callId, FERTIG);
  await aufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId });
}

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

test("melden beide Leitungen „aufgelegt“, bevor ElevenLabs das Gespräch fertig hat, wird nichts bewertet und nichts gemeldet, und get_call_result sagt, dass das Ergebnis noch kommt", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_noch_nicht_fertig");
  await wartetAufNaechstenAbruf(t, welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await wartetAufNaechstenAbruf(t, welt, id);
  await erwarteNochOffen(welt, id);
});

test("hat ElevenLabs das Gespräch 60 Sekunden nach dem Auflegen fertig, entstehen aus dem ganzen Gespräch genau ein Ergebnis, eine Meldung und eine Aufgabe", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_fertig_nach_60_s");
  await wartetAufNaechstenAbruf(t, welt, id);
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("besteht das fertige Gespräch nur aus einem Satz des Angerufenen, entsteht auch daraus genau ein Ergebnis, und das Transkript wird gelöscht", GRENZE, async (t) => {
  const id = await verbundenOhneZeilen(welt, "call_nur_eine_zeile");
  welt.anbieter.gespraechIst(id, NUR_EINE_ZEILE);
  await legeAuf(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("braucht ElevenLabs drei Minuten, bewertet auch der Lauf, der jede Minute Transkripte aufräumt, das Gespräch nicht vorher", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_fertig_nach_3_min");
  await wartetAufNaechstenAbruf(t, welt, id);
  await welt.vergehen(3 * MINUTE_MS);
  await wartetAufNaechstenAbruf(t, welt, id);
  await minutenlauf(t, welt);
  await minutenlauf(t, welt);
  assert.equal(welt.modell.aufrufe(id).length, 0, "der Minutenlauf darf nicht die bloße Begrüßung bewerten");
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(LETZTER_ABRUF_NACH_MS - 3 * MINUTE_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("hat ElevenLabs das Gespräch 600 Sekunden nach dem Auflegen nicht fertig, ist der Anruf beendet, ohne Auswertung und ohne Fehlermeldung; war es nach 590 Sekunden fertig, kommt das Ergebnis noch", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_nie_fertig");
  const rechtzeitig = await aufgelegt(welt, "call_fertig_nach_590_s");
  await welt.vergehen(KURZ_VOR_DEM_LETZTEN_ABRUF_MS);
  for (const callId of [id, rechtzeitig]) {
    await wartetAufNaechstenAbruf(t, welt, callId);
    await erwarteNochOffen(welt, callId);
  }
  welt.anbieter.gespraechIst(rechtzeitig, FERTIG);
  await welt.vergehen(LETZTER_ABRUF_NACH_MS - KURZ_VOR_DEM_LETZTEN_ABRUF_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: rechtzeitig });
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
});

for (const { fall, id, antwort } of [
  { fall: "das Gespräch als gescheitert", id: "call_bei_elevenlabs_gescheitert", antwort: GESCHEITERT },
  { fall: "ein fertiges Gespräch ohne gesprochene Zeile", id: "call_ohne_gesprochene_zeile", antwort: OHNE_GESPROCHENE_ZEILE },
])
  test(`meldet ElevenLabs ${fall}, steht mit diesem Abruf fest, dass keine Auswertung möglich ist`, GRENZE, async (t) => {
    welt.anbieter.gespraechIst(id, antwort);
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
  });

test("scheitert die erste Bewertung und ist das Gespräch danach bei ElevenLabs weg, entsteht das Ergebnis fünf Minuten später trotzdem aus dem ganzen Gespräch", GRENZE, async (t) => {
  const id = "call_zweiter_versuch";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  welt.anbieter.gespraechIst(id, NICHT_MEHR_DA);
  welt.modell.behebe(id);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
});

test("scheitert die Bewertung dreimal, wartet get_call_result nicht für immer, sondern sagt, dass keine Auswertung möglich ist; die Kurzfassung von ElevenLabs sieht der Kunde nie", GRENZE, async (t) => {
  const id = "call_bewertung_scheitert";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  const erwarteKeinenTextVonElevenLabs = async () => {
    const liste = await werkzeug(welt.srv, "list_calls");
    assert.ok(JSON.stringify(liste).includes(id), "Vorbedingung: list_calls nennt den Anruf");
    for (const antwort of [liste, await ergebnisVon(welt, id), await folgenVon(welt.srv.sql, id)]) assert.ok(!JSON.stringify(antwort).includes(TEXT_VON_ELEVENLABS), JSON.stringify(antwort));
  };
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await erwarteKeinenTextVonElevenLabs();
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 3 });
  await erwarteKeinenTextVonElevenLabs();
});

test("antwortet das Modell auf eine hängende Bewertung erst, wenn die nächste das Ergebnis schon geliefert hat, bekommt der Kunde keine zweite Meldung und keine zweite Aufgabe", GRENZE, async (t) => {
  const id = "call_ueberholte_bewertung";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.halteFest(id);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });
  welt.modell.antworteWieder(id);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
  welt.modell.gibFrei();
  await anrufMitErgebnis(t, welt, "call_nach_spaeter_antwort");
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
});

test("meldet die Datenbank beim Speichern des Ergebnisses einmal einen Fehler, geht das Ergebnis nicht verloren, sondern entsteht fünf Minuten später genau einmal", GRENZE, async (t) => {
  const id = "call_speichern_scheitert";
  t.after(() => welt.srv.sql(AUFGABEN_BEHEBEN_SQL));
  await welt.srv.sql(AUFGABEN_STOEREN_SQL);
  await welt.srv.sql(aufgabenStoerenFuerSql(id));
  welt.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });
  await anrufMitErgebnis(t, welt, "call_waehrend_der_stoerung");
  await erwarteNochOffen(welt, id);
  await welt.srv.sql(AUFGABEN_BEHEBEN_SQL);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
});

test("verlangt ElevenLabs, dass Hermes das Gespräch dort löscht, geschieht das erst, wenn das Ergebnis da ist oder keine Auswertung möglich ist", GRENZE, async (t) => {
  const mitErgebnis = "call_loeschen_nach_ergebnis";
  const ohneErgebnis = "call_loeschen_nach_ablauf";
  for (const id of [mitErgebnis, ohneErgebnis]) {
    welt.anbieter.gespraechIst(id, FERTIG);
    welt.modell.stoere(id);
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  }
  await welt.vergehen(3 * MINUTE_MS);
  await minutenlauf(t, welt);
  for (const id of [mitErgebnis, ohneErgebnis]) assert.equal(welt.anbieter.geloescht(id), 0, "solange das Ergebnis aussteht, bleibt das Gespräch bei ElevenLabs");

  welt.modell.behebe(mitErgebnis);
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: mitErgebnis, modellaufrufe: 2 });
  await bewertungGescheitert(t, welt, { callId: ohneErgebnis, aufrufe: 2 });
  await minutenlauf(t, welt);
  assert.deepEqual([await kostenzeilen(welt.srv, mitErgebnis), welt.anbieter.geloescht(mitErgebnis)], [1, 1], "nach dem Ergebnis: Kosten gespeichert, dann gelöscht");
  assert.equal(welt.anbieter.geloescht(ohneErgebnis), 0);

  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: ohneErgebnis, modellaufrufe: 3 });
  await minutenlauf(t, welt);
  assert.deepEqual([await kostenzeilen(welt.srv, ohneErgebnis), welt.anbieter.geloescht(ohneErgebnis)], [1, 1], "auch ohne Ergebnis: Kosten gespeichert, dann gelöscht");
});

test("startet Hermes zwischen dem Auflegen und dem fertigen Gespräch neu, entsteht das Ergebnis trotzdem", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = await aufgelegt(eigene, "call_neustart");
  await wartetAufNaechstenAbruf(t, eigene, id);
  eigene.srv = await eigene.srv.neustart();
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
});

test("war Hermes nach dem Auflegen länger aus, als es auf ElevenLabs wartet, fragt es beim Start trotzdem zuerst nach und erstellt das Ergebnis", START, async (t) => {
  const eigene = await starteWelt({ uhrVorMs: 2 * LETZTER_ABRUF_NACH_MS });
  t.after(() => eigene.stop());
  const id = await aufgelegt(eigene, "call_lange_aus");
  await wartetAufNaechstenAbruf(t, eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.srv = await eigene.srv.neustart();
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
});

test("hat der Kunde Zusammenfassungen abgeschaltet, wird nichts bewertet und nichts gemeldet, das Transkript gelöscht, und der Text von ElevenLabs erscheint nicht als Ergebnis", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false });
  t.after(() => eigene.stop());
  const id = await aufgelegt(eigene, "call_ohne_zusammenfassung");
  await wartetAufNaechstenAbruf(t, eigene, id);
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  const ergebnis = await ergebnisDa(t, eigene, id);
  assert.equal(ergebnis.result_summary, null);
  assert.equal(eigene.modell.aufrufe(id).length, 0);
  const { meldungen, zeilen } = await folgenVon(eigene.srv.sql, id);
  assert.deepEqual({ meldungen, zeilen }, { meldungen: [], zeilen: 0 });
  assert.ok(!JSON.stringify(await werkzeug(eigene.srv, "list_calls")).includes(TEXT_VON_ELEVENLABS));
});

test("spricht im fertigen Gespräch nur der Agent, sagt get_call_result auch bei abgeschalteten Zusammenfassungen, dass keine Person erreicht wurde", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false });
  t.after(() => eigene.stop());
  const id = "call_nur_menue_ohne_zusammenfassung";
  eigene.anbieter.gespraechIst(id, NUR_AGENT);
  await aufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  assert.equal((await ergebnisDa(t, eigene, id)).reached, "nobody");
});

test("startet Hermes während des dritten und letzten Bewertungsversuchs neu, wartet get_call_result nicht für immer, sondern sagt, dass keine Auswertung möglich ist", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = "call_neustart_im_dritten_versuch";
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.modell.stoere(id);
  await aufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 1 });
  await eigene.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 2 });
  eigene.modell.halteFest(id);
  await eigene.vergehen(DRITTER_VERSUCH_NACH_MS);
  await bewertungBegonnen(t, eigene, { callId: id, aufrufe: 3 });
  eigene.srv = await eigene.srv.neustart();
  await eigene.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, eigene, { callId: id, modellaufrufe: 3 });
});

test("stirbt der Server während des dritten und letzten Bewertungsversuchs, wartet get_call_result nicht für immer, sondern sagt eine halbe Stunde später, dass keine Auswertung möglich ist", GRENZE, async (t) => {
  const id = "call_server_stirbt_im_dritten_versuch";
  welt.anbieter.gespraechIst(id, FERTIG);
  await aufgelegt(welt, id);
  await wartetAufNaechstenAbruf(t, welt, id);
  await welt.srv.sql(DRITTER_VERSUCH_BELEGT_SQL, [id, new Date(welt.jetztMs).toISOString()]);
  await welt.srv.sql(NAECHSTER_TAKT_SQL, [id, new Date(welt.jetztMs + 30 * MINUTE_MS).toISOString()]);
  await erwarteNochOffen(welt, id);
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 0 });
});

test("ist das Transkript nach 24 Stunden gelöscht, bevor eine Bewertung gelang, wartet get_call_result nicht für immer, sondern sagt, dass keine Auswertung möglich ist", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = "call_transkript_nach_24_h_weg";
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.modell.stoere(id);
  await aufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 1 });
  await eigene.vergehen(TRANSKRIPT_FRIST_UM_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 2 });
  starteMinutenlauf(eigene.srv);
  await warte(t, eigene, { worauf: `das Transkript von ${id} ist 24 Stunden nach dem Anruf gelöscht`, bis: () => transkriptGeschlossen(eigene.srv.sql, id) });
  await eigene.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, eigene, { callId: id, modellaufrufe: 2 });
});

test("haben frühere Anrufe eines Kunden ihr Ergebnis, halten sie das Ergebnis eines späteren Anrufs nicht auf, auch wenn Hermes je Takt nur einen Anruf abfragt", START, async (t) => {
  const eigene = await starteWelt({ uhrVorMs: 10 * MINUTE_MS, env: { FRISTEN_LIMIT_JE_MANDANT: "1" } });
  t.after(() => eigene.stop());
  for (const nr of [1, 2, 3, 4]) await anrufMitErgebnis(t, eigene, `call_frueher_${nr}`);
  eigene.srv = await eigene.srv.neustart();
  eigene.jetztMs = nowSeconds() * SEKUNDE_MS;
  await eigene.vergehen(0);
  await anrufMitErgebnis(t, eigene, "call_spaeter");
});
