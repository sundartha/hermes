import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BESCHRIFTUNGEN,
  anrufBeenden,
  beendeterAnruf,
  mitBeschriftungsServer,
  pruefeBeschriftungen,
  ohneBeschriftungen,
} from "../helpers/beschriftungen-server.js";
import { ANTWORT, TEXT_IN_HOECHSTLAENGE, ersterOhnePlatzhalter } from "../helpers/uebersetzungsmodell-attrappe.js";

const TESTSPRACHEN = ["es", "pt", "el", "ja", "de", "fr"];
const ZEITGRENZE_MS = 120_000;

let zielZaehler = 0;
const naechstesZiel = () => `+4915112341${String(100 + zielZaehler++)}`;

async function anrufen(werkzeug, language) {
  const ergebnis = await werkzeug("place_call", { to: naechstesZiel(), objective: `Termin vereinbaren (${language})`, opening_sentence: "Es geht um einen Termin.", language });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis;
}

function wahlen(srv) {
  const { pfade } = srv.vorspannAttrappe;
  return pfade.filter((pfad) => pfad === "/v2/calls").length;
}

test("Kriterium 7: place_call liefert fuer jede Testsprache unter hermes/labels eine Beschriftung je Schluessel des englischen Bestands, Platzhalter erhalten", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitBeschriftungsServer([], async ({ lage, modell, werkzeug }) => {
    for (const sprache of TESTSPRACHEN) {
      const ergebnis = await anrufen(werkzeug, sprache);
      pruefeBeschriftungen(ergebnis, modell, `place_call ${sprache}`);
      await anrufBeenden(t, lage.srv, ergebnis.structuredContent.call_id);
    }
  });
});

test("Kriterium 7: get_call_status, get_call_result und list_calls liefern die Beschriftungen der Anrufsprache mit", async () => {
  const fertig = beendeterAnruf({ id: "call_beschriftung_pt", language: "pt" });
  await mitBeschriftungsServer([fertig], async ({ modell, werkzeug }) => {
    const callId = (await anrufen(werkzeug, "es")).structuredContent.call_id;
    const status = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: callId, language: "es" }), modell, "get_call_status es");
    const liste = pruefeBeschriftungen(await werkzeug("list_calls", { language: "es" }), modell, "list_calls mit neuestem Anruf es");
    assert.deepEqual(liste, status, "list_calls traegt die Beschriftungen des neuesten Anrufs (es)");
    pruefeBeschriftungen(await werkzeug("get_call_result", { call_id: fertig.id, language: "pt" }), modell, "get_call_result pt");
  });
});

test("Kriterium 8: zwei gleichzeitige Anrufe in es fragen das Uebersetzungsmodell genau einmal, und nach einem Neustart kommen wortgleich dieselben Texte ohne neue Anfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitBeschriftungsServer([], async ({ lage, modell, werkzeug, neustart }) => {
    modell.halten();
    const beide = Promise.all([anrufen(werkzeug, "es"), anrufen(werkzeug, "es")]);
    await lage.srv.warteBis(t, () => wahlen(lage.srv) >= 2);
    modell.freigeben();
    const [erster, zweiter] = await beide;
    const ids = [erster.structuredContent.call_id, zweiter.structuredContent.call_id];

    const vorher = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: ids[0], language: "es" }), modell, "get_call_status erster Anruf");
    const zweite = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: ids[1], language: "es" }), modell, "get_call_status zweiter Anruf");
    assert.deepEqual(zweite, vorher, "beide Anrufe in es zeigen dieselben Texte");
    assert.equal(modell.anfragen(), 1, "das Uebersetzungsmodell wird fuer es genau einmal gefragt, auch bei zwei gleichzeitigen Anrufen");
    for (const callId of ids) await anrufBeenden(t, lage.srv, callId);

    await neustart();
    const nachNeustart = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: ids[0], language: "es" }), modell, "get_call_status nach Neustart");
    assert.deepEqual(nachNeustart, vorher, "nach dem Neustart wortgleich dieselben Texte");
    const neuerAnruf = await anrufen(werkzeug, "es");
    assert.deepEqual(neuerAnruf._meta?.[BESCHRIFTUNGEN], vorher, "ein spaeterer Anruf in es zeigt wortgleich dieselben Texte");
    assert.equal(modell.anfragen(), 1, "nach dem Neustart wird fuer es nicht erneut uebersetzt");
  });
});

const nenntSprachcode = (anweisung, code) => new RegExp(`(^|[^a-z-])${code}([^a-z-]|$)`).test(anweisung);

test("Kriterium 7: die Hauptsprache des Anrufs bestimmt die Texte: en braucht keine Anfrage, es-MX teilt die Texte von es, el bekommt eine eigene Anfrage, die den Code el nennt", async () => {
  const anrufe = {
    en: beendeterAnruf({ id: "call_hauptsprache_en", language: "en" }),
    es: beendeterAnruf({ id: "call_hauptsprache_es", language: "es" }),
    esMx: beendeterAnruf({ id: "call_hauptsprache_es_mx", language: "es-MX" }),
    el: beendeterAnruf({ id: "call_hauptsprache_el", language: "el" }),
  };
  await mitBeschriftungsServer(Object.values(anrufe), async ({ modell, werkzeug }) => {
    const status = (anruf) => werkzeug("get_call_status", { call_id: anruf.id, language: anruf.language });
    const englisch = await status(anrufe.en);
    assert.notEqual(englisch.isError, true, JSON.stringify(englisch));
    assert.ok(ohneBeschriftungen(englisch), "ein Anruf in en zeigt die englischen Schluessel selbst, ohne hermes/labels");
    assert.equal(modell.anfragen(), 0, "fuer en wird das Uebersetzungsmodell nicht gefragt");

    const spanisch = pruefeBeschriftungen(await status(anrufe.es), modell, "get_call_status es");
    assert.equal(modell.anfragen(), 1, "fuer es wird das Uebersetzungsmodell einmal gefragt");
    assert.ok(nenntSprachcode(modell.systemanweisung(1), "es"), `die Anfrage nennt den Sprachcode es: ${modell.systemanweisung(1)}`);
    const mexikanisch = pruefeBeschriftungen(await status(anrufe.esMx), modell, "get_call_status es-MX");
    assert.deepEqual(mexikanisch, spanisch, "es-MX zeigt die gespeicherten Texte der Hauptsprache es");
    assert.equal(modell.anfragen(), 1, "fuer es-MX wird nicht erneut uebersetzt");

    const griechisch = pruefeBeschriftungen(await status(anrufe.el), modell, "get_call_status el");
    assert.equal(modell.anfragen(), 2, "fuer el wird das Uebersetzungsmodell eigens gefragt");
    assert.ok(nenntSprachcode(modell.systemanweisung(2), "el"), `die Anfrage nennt den Sprachcode el: ${modell.systemanweisung(2)}`);
    assert.notDeepEqual(griechisch, spanisch, "el zeigt eigene Texte, nicht die von es");
  });
});

test("Kriterium 7: ein Text in genau der Hoechstlaenge ist gueltig und wird angezeigt", async () => {
  const anruf = beendeterAnruf({ id: "call_hoechstlaenge_nl", language: "nl" });
  await mitBeschriftungsServer([anruf], async ({ modell, werkzeug }) => {
    modell.antworteMit(ANTWORT.GENAU_HOECHSTLAENGE);
    const beschriftungen = pruefeBeschriftungen(await werkzeug("get_call_status", { call_id: anruf.id, language: "nl" }), modell, "get_call_status nl");
    const schluessel = ersterOhnePlatzhalter(modell.schluessel());
    assert.equal(beschriftungen[schluessel], TEXT_IN_HOECHSTLAENGE, `"${schluessel}" zeigt den Text in Hoechstlaenge`);
  });
});
