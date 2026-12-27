import assert from "node:assert/strict";
import { test } from "node:test";

import { prozent } from "../../src/ui/widgets/agent-status/karte.ts";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { probeMeta, UNUEBERSETZTE_TEXTE } from "../helpers/widget-uebersetzung.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const STATUS = (await ausgelieferteWidgets())["agent-status"];
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };

const NUTZUNGSWERTE = [
  ["42", 42],
  [" 7.5 ", 7.5],
  ["130", 100],
  ["—", null],
  ["", null],
  ["abc", null],
  ["1e3", null],
  ["-5", null],
];

for (const [text, erwartet] of NUTZUNGSWERTE) {
  test(`Statuskarte: der Nutzungswert ${JSON.stringify(text)} gilt als ${erwartet === null ? "kein Wert" : `${String(erwartet)} %`}`, () => {
    assert.equal(prozent(text), erwartet);
  });
}

const mitAnrufen = (callsThisMonth, sprache) => ({ _meta: anrufMeta(sprache), structuredContent: { callsThisMonth } });
const danach = (params) => ({ method: "ui/notifications/tool-result", params });

const MONATSSAETZE = [
  ["en", { werkzeugergebnis: mitAnrufen(19, "en") }, "19 this month"],
  ["de", { werkzeugergebnis: mitAnrufen(3, "de") }, "3 in diesem Monat"],
  ["fr, noch kein Anruf", { werkzeugergebnis: mitAnrufen(0, "fr") }, "0 ce mois-ci"],
  ["neue Anzahl", { werkzeugergebnis: mitAnrufen(3, "de"), nachrichten: [danach(mitAnrufen(4, "de"))] }, "4 in diesem Monat"],
  ["Wechsel von de auf fr", { werkzeugergebnis: mitAnrufen(19, "de"), nachrichten: [danach({ _meta: anrufMeta("fr") })] }, "19 ce mois-ci"],
  ["keine Zahl", { werkzeugergebnis: mitAnrufen("x19", "de") }, "x19"],
  ["keine Anzahl im Ergebnis", { werkzeugergebnis: { _meta: anrufMeta("de"), structuredContent: {} } }, "—"],
];

test("Statuskarte: die Anrufe des Monats stehen als Satz in der Sprache des Kunden, auch nach einem Sprachwechsel", OPTIONS, async () => {
  const faelle = MONATSSAETZE.map(([, fall]) => ({ html: STATUS, breite: 420, ...fall }));
  const gemessen = await zeigeKarten(chrome, faelle, `(doc) => doc.querySelector('[data-mcp="callsThisMonth"]').innerText.trim()`);
  const gesehen = Object.fromEntries(MONATSSAETZE.map(([name], i) => [name, gemessen[i]]));
  assert.deepEqual(gesehen, Object.fromEntries(MONATSSAETZE.map(([name, , erwartet]) => [name, erwartet])));
});

test("Statuskarte: außer dem Markennamen und den Angaben des Kontos steht jeder Text in der Sprache des Kunden", OPTIONS, async () => {
  const structuredContent = { owner: "Antonio", number: "+49 211 5550142", callsThisMonth: 3, planUsagePercent: 38, permissions: "Teilt keine Daten" };
  const [texte] = await zeigeKarten(chrome, [{ html: STATUS, breite: 420, werkzeugergebnis: { _meta: probeMeta(), structuredContent } }], UNUEBERSETZTE_TEXTE);
  assert.deepEqual(texte, ["Hermes", "38", "%", "Antonio", "+49 211 5550142", "Teilt keine Daten"]);
});
