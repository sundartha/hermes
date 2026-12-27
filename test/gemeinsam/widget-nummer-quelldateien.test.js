import assert from "node:assert/strict";
import { test } from "node:test";

import { probeMeta, UNUEBERSETZTE_TEXTE } from "../helpers/widget-uebersetzung.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const NUMMER = (await ausgelieferteWidgets())["my-number"];
const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };

const mitNummer = (number) => ({ structuredContent: { number } });
const danach = (params) => ({ method: "ui/notifications/tool-result", params });

const NUMMERN = [
  ["Spanien", { werkzeugergebnis: mitNummer("+34911234567") }, "+34 911 234 567"],
  ["deutsches Festnetz", { werkzeugergebnis: mitNummer("+49711123456") }, "+49 711 123 456"],
  ["eine neue Nummer ersetzt die alte", { werkzeugergebnis: mitNummer("+34911234567"), nachrichten: [danach(mitNummer("+49711123456"))] }, "+49 711 123 456"],
  ["Ergebnis ohne Nummer", { werkzeugergebnis: { structuredContent: {} } }, "—"],
  ["leere Nummer", { werkzeugergebnis: mitNummer("") }, "—"],
  ["die Nummer fällt weg", { werkzeugergebnis: mitNummer("+34911234567"), nachrichten: [danach(mitNummer(""))] }, "—"],
];

const GESEHEN_UND_VORGELESEN = `(doc) => {
  const nummer = doc.querySelector(".nummer");
  const gruppen = [];
  let rechts = -Infinity;
  for (const teil of nummer.children) {
    const kasten = teil.getBoundingClientRect();
    if (kasten.left - rechts > 1.5) gruppen.push("");
    gruppen[gruppen.length - 1] += teil.innerText.trim();
    rechts = kasten.right;
  }
  return { gesehen: gruppen.join(" "), vorgelesen: nummer.getAttribute("aria-label") };
}`;

test("Nummernkarte: die Nummer ist gegliedert zu lesen und wird so vorgelesen, ohne Nummer steht ein Strich", OPTIONS, async () => {
  const faelle = NUMMERN.map(([, fall]) => ({ html: NUMMER, breite: 420, bewegung: "reduce", ...fall }));
  const gemessen = await zeigeKarten(chrome, faelle, GESEHEN_UND_VORGELESEN);
  const erhalten = Object.fromEntries(NUMMERN.map(([name], i) => [name, gemessen[i]]));
  assert.deepEqual(erhalten, Object.fromEntries(NUMMERN.map(([name, , text]) => [name, { gesehen: text, vorgelesen: text }])));
});

test("Nummernkarte: außer dem Markennamen und der Nummer steht jeder Text in der Sprache des Kunden", OPTIONS, async () => {
  const werkzeugergebnis = { _meta: probeMeta(), ...mitNummer("+34911234567") };
  const [texte] = await zeigeKarten(chrome, [{ html: NUMMER, breite: 420, werkzeugergebnis }], UNUEBERSETZTE_TEXTE);
  assert.deepEqual(texte, ["Hermes", "+34", "911", "234", "567"]);
});
