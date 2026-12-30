import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { AUFGABE, FERTIG, URTEIL, ZUSAMMENFASSUNG, folgenVon } from "./gespraech-nach-auflegen.js";
import { MINUTE_MS } from "./transkript-lauf-hilfen.js";
import {
  DRITTER_VERSUCH_NACH_MS, ERSTER_ABRUF_NACH_MS, SEKUNDE_MS, ZWEITER_VERSUCH_NACH_MS,
  aufgelegt, bewertungBegonnen, bewertungGescheitert, ergebnisDa, erwarteErgebnisAusGanzemGespraech, erwarteKeineAuswertungMoeglich, erwarteNochOffen, minutenlauf, starteWelt, warte,
} from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const KURZ_VOR_DEM_ZWEITEN_VERSUCH_MS = 4 * MINUTE_MS;

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

async function weitererAnrufFertig(t, callId) {
  welt.anbieter.gespraechIst(callId, FERTIG);
  await aufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId });
}

const mitUrteil = (felder) => JSON.stringify({ ...URTEIL, ...felder });

for (const { fall, id, antwort } of [
  { fall: "Text ohne JSON", id: "call_unlesbar_text", antwort: "Leider kann ich dieses Gespraech nicht zusammenfassen." },
  { fall: "abgeschnittenes JSON", id: "call_unlesbar_abgeschnitten", antwort: JSON.stringify(URTEIL).slice(0, 40) },
  { fall: "JSON mit leerer summary", id: "call_unlesbar_leer", antwort: mitUrteil({ summary: "" }) },
])
  test(`liefert das Modell ${fall}, ist das kein Ergebnis: Der Kunde bekommt keine leere Meldung, und fünf Minuten später entsteht das Ergebnis aus dem ganzen Gespräch`, GRENZE, async (t) => {
    welt.anbieter.gespraechIst(id, FERTIG);
    welt.modell.antworteMit(id, antwort);
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
    await weitererAnrufFertig(t, id.replace("call_", "call_danach_"));
    await erwarteNochOffen(welt, id);
    welt.modell.antworteNormal(id);
    await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
    await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 2 });
  });

const SCHRITT = { who: "customer", what: AUFGABE, until: null };

for (const { fall, id, next_steps, erwartet } of [
  { fall: "ein Objekt statt einer Liste", id: "call_aufgaben_objekt", next_steps: { a: 1 }, erwartet: [] },
  { fall: "eine Liste mit null", id: "call_aufgaben_null", next_steps: [null, SCHRITT], erwartet: [AUFGABE] },
  { fall: "eine Liste mit einem Schritt ohne Text", id: "call_aufgaben_leer", next_steps: [{ ...SCHRITT, what: "" }, SCHRITT], erwartet: [AUFGABE] },
])
  test(`liefert das Modell als nächste Schritte ${fall}, wird das Ergebnis mit den Aufgaben aus den gültigen Schritten gespeichert und nicht noch einmal bezahlt`, GRENZE, async (t) => {
    welt.anbieter.gespraechIst(id, FERTIG);
    welt.modell.antworteMit(id, mitUrteil({ next_steps }));
    await aufgelegt(welt, id);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    assert.equal((await ergebnisDa(t, welt, id)).result_summary, ZUSAMMENFASSUNG);
    const { aufgaben, zeilen } = await folgenVon(welt.srv.sql, id);
    assert.deepEqual(aufgaben, erwartet, "nur Aufgaben mit Text landen im Posteingang");
    assert.equal(zeilen, 0);
    await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
    await weitererAnrufFertig(t, id.replace("call_", "call_danach_"));
    assert.equal(welt.modell.aufrufe(id).length, 1);
  });

test("läuft eine Bewertung noch, beginnt Hermes weder beim nächsten Abfragen noch im Minutenlauf eine zweite", GRENZE, async (t) => {
  const id = "call_bewertung_laeuft_noch";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.halteFest(id);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungBegonnen(t, welt, { callId: id, aufrufe: 1 });
  await welt.vergehen(SEKUNDE_MS);
  await minutenlauf(t, welt);
  await welt.vergehen(3 * MINUTE_MS);
  await minutenlauf(t, welt);
  assert.equal(welt.modell.aufrufe(id).length, 1, "solange die erste Bewertung läuft, zahlt der Kunde keine zweite");
  welt.modell.antworteWieder(id);
  welt.modell.gibFrei();
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id });
});

test("fällt das Modell eine halbe Stunde aus, versucht Hermes es nach fünf und dann nach dreißig Minuten wieder, nicht jede Minute; am Ende gibt es genau ein Ergebnis", GRENZE, async (t) => {
  const id = "call_modell_faellt_aus";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });

  await welt.vergehen(KURZ_VOR_DEM_ZWEITEN_VERSUCH_MS - ERSTER_ABRUF_NACH_MS);
  await minutenlauf(t, welt);
  await weitererAnrufFertig(t, "call_nach_vier_minuten");
  assert.equal(welt.modell.aufrufe(id).length, 1, "vor Ablauf von fünf Minuten gibt es keinen zweiten Versuch");
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS - KURZ_VOR_DEM_ZWEITEN_VERSUCH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });

  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await minutenlauf(t, welt);
  await weitererAnrufFertig(t, "call_nach_zehn_minuten");
  assert.equal(welt.modell.aufrufe(id).length, 2, "nach dem zweiten Fehlschlag wartet Hermes länger, damit der letzte Versuch nicht in denselben Ausfall fällt");
  welt.modell.behebe(id);
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS - ZWEITER_VERSUCH_NACH_MS + SEKUNDE_MS);
  await erwarteErgebnisAusGanzemGespraech(t, welt, { callId: id, modellaufrufe: 3 });
});

test("sind alle drei Versuche verbraucht, sagt eine Logzeile, dass dieser Anruf keine Zusammenfassung bekommt", GRENZE, async (t) => {
  const id = "call_versuche_verbraucht";
  welt.anbieter.gespraechIst(id, FERTIG);
  welt.modell.stoere(id);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 1 });
  await welt.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await bewertungGescheitert(t, welt, { callId: id, aufrufe: 2 });
  await welt.vergehen(DRITTER_VERSUCH_NACH_MS);
  await erwarteKeineAuswertungMoeglich(t, welt, { callId: id, modellaufrufe: 3 });
  const zeile = new RegExp(`\\[summary\\][^\\n]*erschoepft[^\\n]*call=${id}(?![\\w])`);
  await warte(t, welt, { worauf: `Logzeile über die verbrauchten Versuche von ${id}`, bis: () => zeile.test(welt.srv.stdout) });
});

test("scheitert die erste Bewertung und startet Hermes danach neu, holt es das Ergebnis genau einmal nach", START, async (t) => {
  const eigene = await starteWelt();
  t.after(() => eigene.stop());
  const id = "call_neustart_nach_fehlschlag";
  eigene.anbieter.gespraechIst(id, FERTIG);
  eigene.modell.stoere(id);
  await aufgelegt(eigene, id);
  await eigene.vergehen(ERSTER_ABRUF_NACH_MS);
  await bewertungGescheitert(t, eigene, { callId: id, aufrufe: 1 });
  eigene.srv = await eigene.srv.neustart();
  eigene.modell.behebe(id);
  await eigene.vergehen(ZWEITER_VERSUCH_NACH_MS);
  await erwarteErgebnisAusGanzemGespraech(t, eigene, { callId: id, modellaufrufe: 2 });
});
