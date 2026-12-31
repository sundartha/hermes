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

const ZUSAGE = [
  { role: "agent", message: "Passt Ihnen Dienstag um 10 Uhr?" },
  { role: "user", message: "Ja, Dienstag um 10 Uhr passt, das ist fest eingetragen." },
];
const ZITAT_ZUSAGE = "Dienstag um 10 Uhr passt";
const TEXT_ZUSAGE = "Der Termin steht.";

const zusage = (quote, weitere = {}) => ({ kind: "agreed", text: TEXT_ZUSAGE, quote, ...weitere });
const ZUGESAGT = { kind: "agreed", text: TEXT_ZUSAGE };

let welt;

before(async () => {
  welt = await starteWelt({ env: { ...MIT_RUECKFRAGEN, EVIDENCE_RETENTION_DAYS: "7" } });
}, START);

after(() => welt?.stop());

const modellSagt = (antwort) => ({ reached: "person", counterparty_answer: antwort });

test("eine Zusage mit wörtlichem Zitat der Gegenseite steht im Ergebnis", GRENZE, async (t) => {
  const id = "call_zusage_belegt";
  await ausgehendAusgewertet(t, welt, { id, zeilen: ZUSAGE, modell: modellSagt(zusage(ZITAT_ZUSAGE)) });
  assert.deepEqual((await ergebnisTeile(welt, id)).counterparty_answer, ZUGESAGT);
});

test("eine Zusage mit erfundenem Zitat gilt weder als Zusage noch als Absage, die Zusammenfassung bleibt", GRENZE, async (t) => {
  const id = "call_zusage_erfunden";
  await ausgehendAusgewertet(t, welt, { id, zeilen: ZUSAGE, modell: modellSagt(zusage("Mittwoch um 9 Uhr passt")) });
  assert.deepEqual(await ergebnisTeile(welt, id), { reached: "person", counterparty_answer: null, summary: "Kurz." });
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
