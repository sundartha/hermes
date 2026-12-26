import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { FERTIG, GESCHEITERT, NICHT_MEHR_DA, OHNE_GESPROCHENE_ZEILE, TEXT_VON_ELEVENLABS, folgenVon, werkzeug } from "./gespraech-nach-auflegen.js";
import { MINUTE_MS } from "./transkript-lauf-hilfen.js";
import {
  ABSTAND_MS, SEKUNDE_MS,
  aufgelegt, ergebnisDa, ergebnisVon, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, erwarteNochOffen, gefragtOhneErgebnis, kostenzeilen, minutenlauf, starteWelt, warte,
} from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const WARTEZEIT_MS = 600 * SEKUNDE_MS;
const KURZ_VOR_ABLAUF_MS = 590 * SEKUNDE_MS;
const ZWEITER_VERSUCH_NACH_MS = 5 * MINUTE_MS + SEKUNDE_MS;
const DRITTER_VERSUCH_NACH_MS = 30 * MINUTE_MS + SEKUNDE_MS;

const anfragenZu = ({ modell }, callId) => modell.aufrufe(callId).length;

async function bewertungGescheitert(t, welt, { callId, aufrufe }) {
  await warte(t, welt, { worauf: `${aufrufe}. Versuch, ${callId} zu bewerten`, bis: () => anfragenZu(welt, callId) >= aufrufe });
  await erwarteNochOffen(welt, callId);
  assert.equal(anfragenZu(welt, callId), aufrufe);
}

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

test("melden beide Leitungen „aufgelegt“, bevor ElevenLabs das Gespräch fertig hat, wird nichts bewertet und nichts gemeldet, und get_call_result sagt, dass das Ergebnis noch kommt", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_noch_nicht_fertig");
  await gefragtOhneErgebnis(t, welt, id);
  await welt.vergehen(ABSTAND_MS);
  await gefragtOhneErgebnis(t, welt, id);
  await erwarteNochOffen(welt, id);
});

for (const { fall, id, nachMs } of [
  { fall: "kurz nach dem Auflegen", id: "call_gleich_fertig", nachMs: ABSTAND_MS },
  { fall: "erst 60 Sekunden nach dem Auflegen", id: "call_fertig_nach_60_s", nachMs: 60 * SEKUNDE_MS },
])
  test(`hat ElevenLabs das Gespräch ${fall} fertig, entstehen aus dem ganzen Gespräch genau ein Ergebnis, eine Meldung und eine Aufgabe`, GRENZE, async (t) => {
    await aufgelegt(welt, id);
    await gefragtOhneErgebnis(t, welt, id);
    welt.anbieter.gespraechIst(id, FERTIG);
    await welt.vergehen(nachMs);
    await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
  });

test("braucht ElevenLabs drei Minuten, bewertet auch der Lauf, der jede Minute fehlende Zusammenfassungen nachholt, das Gespräch nicht vorher", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_fertig_nach_3_min");
  await gefragtOhneErgebnis(t, welt, id);
  await welt.vergehen(3 * MINUTE_MS);
  await gefragtOhneErgebnis(t, welt, id);
  await minutenlauf(t, welt);
  await minutenlauf(t, welt);
  assert.equal(welt.modell.aufrufe(id).length, 0, "der Minutenlauf darf nicht die bloße Begrüßung bewerten");
  welt.anbieter.gespraechIst(id, FERTIG);
  await welt.vergehen(ABSTAND_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("hat ElevenLabs das Gespräch 600 Sekunden nach dem Auflegen nicht fertig, ist der Anruf beendet, ohne Auswertung und ohne Fehlermeldung; nach 590 Sekunden kommt das Ergebnis noch", GRENZE, async (t) => {
  const id = await aufgelegt(welt, "call_nie_fertig");
  const rechtzeitig = await aufgelegt(welt, "call_fertig_nach_590_s");
  for (const callId of [id, rechtzeitig]) await gefragtOhneErgebnis(t, welt, callId);
  await welt.vergehen(KURZ_VOR_ABLAUF_MS);
  for (const callId of [id, rechtzeitig]) {
    await gefragtOhneErgebnis(t, welt, callId);
    await erwarteNochOffen(welt, callId);
  }
  welt.anbieter.gespraechIst(rechtzeitig, FERTIG);
  await welt.vergehen(ABSTAND_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: rechtzeitig });
  await gefragtOhneErgebnis(t, welt, id);
  await welt.vergehen(WARTEZEIT_MS - KURZ_VOR_ABLAUF_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
});

for (const { fall, id, antwort } of [
  { fall: "das Gespräch als gescheitert", id: "call_bei_elevenlabs_gescheitert", antwort: GESCHEITERT },
  { fall: "ein fertiges Gespräch ohne gesprochene Zeile", id: "call_ohne_gesprochene_zeile", antwort: OHNE_GESPROCHENE_ZEILE },
])
  test(`meldet ElevenLabs ${fall}, steht sofort fest, dass keine Auswertung möglich ist`, GRENZE, async (t) => {
    welt.anbieter.gespraechIst(id, antwort);
    await aufgelegt(welt, id);
    await erwarteKeineAuswertungMoeglich(t, welt, { callId: id });
  });

test("scheitert die erste Bewertung und ist das Gespräch danach bei ElevenLabs weg, entsteht das Ergebnis fünf Minuten später trotzdem aus dem ganzen Gespräch", GRENZE, async (t) => {
  const id = "call_zweiter_versuch";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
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

test("verlangt ElevenLabs, dass Hermes das Gespräch dort löscht, geschieht das erst, wenn das Ergebnis da ist oder keine Auswertung möglich ist", GRENZE, async (t) => {
  const mitErgebnis = "call_loeschen_nach_ergebnis";
  const ohneErgebnis = "call_loeschen_nach_ablauf";
  for (const id of [mitErgebnis, ohneErgebnis]) {
    welt.anbieter.gespraechIst(id, FERTIG);
    welt.modell.stoere(id);
    await aufgelegt(welt, id);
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
  await gefragtOhneErgebnis(t, eigene, id);
  eigene.srv = await eigene.srv.neustart();
  const vorher = eigene.anbieter.gefragt(id);
  await warte(t, eigene, { worauf: `nach dem Neustart fragt Hermes ElevenLabs wieder nach ${id}`, bis: () => eigene.anbieter.gefragt(id) > vorher });
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
});

test("war Hermes nach dem Auflegen länger aus, als es auf ElevenLabs wartet, fragt es beim Start trotzdem zuerst nach und erstellt das Ergebnis", START, async (t) => {
  const eigene = await starteWelt({ uhrVorMs: 2 * WARTEZEIT_MS });
  t.after(() => eigene.stop());
  const id = await aufgelegt(eigene, "call_lange_aus");
  await gefragtOhneErgebnis(t, eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.srv = await eigene.srv.neustart();
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id });
});

test("hat der Kunde Zusammenfassungen abgeschaltet, wird nichts bewertet, das Transkript gelöscht, und der Text von ElevenLabs erscheint nicht als Ergebnis", START, async (t) => {
  const eigene = await starteWelt({ allowSummaries: false });
  t.after(() => eigene.stop());
  const id = await aufgelegt(eigene, "call_ohne_zusammenfassung");
  await gefragtOhneErgebnis(t, eigene, id);
  await erwarteNochOffen(eigene, id);
  eigene.anbieter.gespraechIst(id, FERTIG);
  await eigene.vergehen(ABSTAND_MS);
  const ergebnis = await ergebnisDa(t, eigene, id);
  assert.equal(ergebnis.result_summary, null);
  assert.equal(eigene.modell.aufrufe(id).length, 0);
  assert.equal((await folgenVon(eigene.srv.sql, id)).zeilen, 0);
  assert.ok(!JSON.stringify(await werkzeug(eigene.srv, "list_calls")).includes(TEXT_VON_ELEVENLABS));
});
