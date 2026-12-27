import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  MIT_RUECKFRAGEN, antwortVon, ausgehendAusgewertet, eingehendAusgewertet, eintragImPosteingang, ergebnisTeile, ergebnisTeileMitPosteingang,
} from "./ergebnis-ueber-werkzeuge.js";
import { starteWelt } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const KARTENNUMMER = "4111 1111 1111 1111";

const FRAGE = { role: "agent", message: "Passt Ihnen Dienstag um 10 Uhr?" };
const gegenseite = (message) => ({ role: "user", message });
const ZUSAGE = [FRAGE, gegenseite("Ja, Dienstag um 10 Uhr passt, das ist fest eingetragen.")];
const ABSAGE = [FRAGE, gegenseite("Nein, einen Termin vergeben wir nicht.")];
const ZITAT_ZUSAGE = "Dienstag um 10 Uhr passt";
const ZITAT_ABSAGE = "einen Termin vergeben wir nicht";
const TEXT_ZUSAGE = "Der Termin steht.";
const TEXT_ABSAGE = "Es gibt keinen Termin.";

const zusage = (quote, weitere = {}) => ({ kind: "agreed", text: TEXT_ZUSAGE, quote, ...weitere });
const absage = (quote, weitere = {}) => ({ kind: "declined", text: TEXT_ABSAGE, quote, ...weitere });
const ZUGESAGT = { kind: "agreed", text: TEXT_ZUSAGE };
const ABGELEHNT = { kind: "declined", text: TEXT_ABSAGE };

let welt;

before(async () => {
  welt = await starteWelt({ env: { ...MIT_RUECKFRAGEN, EVIDENCE_RETENTION_DAYS: "7" } });
}, START);

after(() => welt?.stop());

const modellSagt = (antwort) => ({ reached: "person", counterparty_answer: antwort });

const BELEGT = [
  { fall: "eine Zusage mit wörtlichem Zitat der Gegenseite", id: "call_zusage_belegt", zeilen: ZUSAGE, antwort: zusage(ZITAT_ZUSAGE), erwartet: ZUGESAGT, zustand: "done_confirmed" },
  { fall: "eine Zusage, deren Zitat nur in Großschreibung und Leerraum abweicht", id: "call_zusage_schreibweise", zeilen: ZUSAGE, antwort: zusage("  DIENSTAG   um 10 Uhr\npasst "), erwartet: ZUGESAGT, zustand: "done_confirmed" },
  { fall: "eine Absage mit wörtlichem Zitat der Gegenseite", id: "call_absage_belegt", zeilen: ABSAGE, antwort: absage(ZITAT_ABSAGE), erwartet: ABGELEHNT, zustand: "not_done" },
];

for (const { fall, id, zeilen, antwort, erwartet, zustand } of BELEGT)
  test(`${fall} steht im Ergebnis`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen, modell: modellSagt(antwort) });
    const ergebnis = await ergebnisTeile(welt, id);
    assert.deepEqual(ergebnis.counterparty_answer, erwartet);
    assert.equal(ergebnis.zustand, zustand);
  });

const UNBELEGT = [
  { fall: "eine Zusage ohne Zitat", id: "call_zusage_ohne_zitat", zeilen: ZUSAGE, antwort: zusage(undefined) },
  { fall: "eine Zusage mit leerem Zitat", id: "call_zusage_leeres_zitat", zeilen: ZUSAGE, antwort: zusage("   ") },
  { fall: "eine Zusage mit erfundenem Zitat", id: "call_zusage_erfunden", zeilen: ZUSAGE, antwort: zusage("Mittwoch um 9 Uhr passt") },
  { fall: "eine Zusage, die nur der Agent ausgesprochen hat", id: "call_zusage_vom_agenten", zeilen: ZUSAGE, antwort: zusage("Passt Ihnen Dienstag") },
  { fall: "eine Zusage, deren Zitat Wörter zusammenzieht", id: "call_zusage_zusammengezogen", zeilen: ZUSAGE, antwort: zusage("10Uhr passt") },
  { fall: "eine Zusage mit Straße statt Strasse im Zitat", id: "call_zusage_strasse", zeilen: [FRAGE, gegenseite("Ja, die Strasse passt.")], antwort: zusage("Straße passt") },
  { fall: "eine Absage ohne Zitat", id: "call_absage_ohne_zitat", zeilen: ABSAGE, antwort: absage(undefined) },
  { fall: "eine Absage mit erfundenem Zitat", id: "call_absage_erfunden", zeilen: ABSAGE, antwort: absage("Wir haben geschlossen") },
  { fall: "eine Absage, die nur der Agent ausgesprochen hat", id: "call_absage_vom_agenten", zeilen: ABSAGE, antwort: absage("Passt Ihnen Dienstag") },
  { fall: "eine Antwort, die weder Zusage noch Absage ist", id: "call_antwort_unbekannt", zeilen: ZUSAGE, antwort: zusage(ZITAT_ZUSAGE, { kind: "maybe" }) },
  { fall: "eine belegte Zusage ohne Text", id: "call_zusage_ohne_text", zeilen: ZUSAGE, antwort: zusage(ZITAT_ZUSAGE, { text: " " }) },
  { fall: "eine Antwort als bloßer Text", id: "call_antwort_als_text", zeilen: ZUSAGE, antwort: "agreed" },
  { fall: "keine Antwort", id: "call_ohne_antwort", zeilen: ZUSAGE, antwort: null },
];

for (const { fall, id, zeilen, antwort } of UNBELEGT)
  test(`${fall} gilt weder als Zusage noch als Absage, die Zusammenfassung bleibt`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen, modell: modellSagt(antwort) });
    assert.deepEqual(await ergebnisTeile(welt, id), { reached: "person", counterparty_answer: null, summary: "Kurz.", zustand: "unconfirmed" });
  });

for (const { ziel, id, wert } of [
  { ziel: "nicht erreichtes", id: "call_zusage_ziel_nein", wert: false },
  { ziel: "unklares", id: "call_zusage_ziel_unklar", wert: "unclear" },
])
  test(`eine belegte Zusage bei ${ziel} Ziel bleibt eine Zusage, gilt aber nicht als erledigt`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen: ZUSAGE, modell: { ...modellSagt(zusage(ZITAT_ZUSAGE)), objective_achieved: wert } });
    const { counterparty_answer: antwort, zustand } = await ergebnisTeile(welt, id);
    assert.deepEqual([antwort, zustand], [ZUGESAGT, "unconfirmed"]);
  });

test("auch der Posteingang nennt die belegte Zusage des Anrufers", GRENZE, async (t) => {
  const id = "call_zusage_eingehend";
  await eingehendAusgewertet(t, welt, { id, zeilen: ZUSAGE, modell: modellSagt(zusage(ZITAT_ZUSAGE)) });
  assert.deepEqual((await ergebnisTeileMitPosteingang(welt, id)).counterparty_answer, ZUGESAGT);
});

test("eine Kartennummer in der Zusage ist in allen drei Werkzeugen maskiert", GRENZE, async (t) => {
  const id = "call_zusage_kartennummer";
  await eingehendAusgewertet(t, welt, { id, zeilen: ZUSAGE, modell: modellSagt(zusage(ZITAT_ZUSAGE, { text: `Zahlt mit Karte ${KARTENNUMMER}.` })) });
  assert.deepEqual((await ergebnisTeileMitPosteingang(welt, id)).counterparty_answer, { kind: "agreed", text: "Zahlt mit Karte ****1111." });
});

test("wörtliche Zitate stehen nach der Auswertung weder in den Werkzeugen noch in der Datenbankzeile noch im Datenexport, auch bei EVIDENCE_RETENTION_DAYS=7", GRENZE, async (t) => {
  const id = "call_zusage_zitat_verworfen";
  await eingehendAusgewertet(t, welt, { id, zeilen: ZUSAGE, modell: { ...modellSagt(zusage(ZITAT_ZUSAGE)), evidence: [ZITAT_ZUSAGE] } });
  assert.deepEqual((await ergebnisTeile(welt, id)).counterparty_answer, ZUGESAGT, "Vorbedingung: das Zitat hat die Zusage belegt");
  const [anfrage] = welt.modell.aufrufe(id);
  assert.doesNotMatch(anfrage, /evidence/, "Hermes bittet das Modell nicht um Zitate zum Aufheben");
  const datenexport = await abrufMitFrist(`${welt.srv.localUrl}/api/tenant-data/export`);
  assert.equal(datenexport.status, HTTP_OK);
  const exportiert = (await datenexport.json()).calls.find((anruf) => anruf.id === id);
  assert.equal(exportiert.summary, "Kurz.", "Vorbedingung: der Export enthält das Ergebnis des Anrufs");
  const { rows: [{ zeile }] } = await welt.srv.sql("SELECT row_to_json(c)::text AS zeile FROM call c WHERE id = $1", [id]);
  const orte = {
    get_call_result: await antwortVon(welt, "get_call_result", { call_id: id, language: "de" }),
    await_call_event: await antwortVon(welt, "await_call_event", { call_id: id }),
    check_inbox: await eintragImPosteingang(welt, id),
    Datenbankzeile: zeile,
    Datenexport: exportiert,
  };
  for (const [ort, inhalt] of Object.entries(orte)) {
    const text = JSON.stringify(inhalt);
    assert.ok(!text.includes(ZITAT_ZUSAGE), `${ort} enthält das wörtliche Zitat: ${text}`);
    assert.doesNotMatch(text, /\bquote\b|\bevidence\b/, `${ort} hat ein Feld für Zitate`);
  }
});
