import assert from "node:assert/strict";
import { test } from "node:test";

import { prozent } from "../../src/ui/widgets/agent-status/karte.ts";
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

test("Statuskarte: außer dem Markennamen und den Angaben des Kontos steht jeder Text in der Sprache des Kunden", OPTIONS, async () => {
  const structuredContent = { owner: "Antonio", number: "+49 211 5550142", callsThisMonth: 3, planUsagePercent: 38, permissions: "Teilt keine Daten" };
  const [texte] = await zeigeKarten(chrome, [{ html: STATUS, breite: 420, werkzeugergebnis: { _meta: probeMeta(), structuredContent } }], UNUEBERSETZTE_TEXTE);
  assert.deepEqual(texte, ["Hermes", "38", "%", "Antonio", "+49 211 5550142", "Teilt keine Daten"]);
});
