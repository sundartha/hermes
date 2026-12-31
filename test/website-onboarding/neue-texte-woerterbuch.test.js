import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { STRINGS } from "../../apps/web/src/lib/i18n.js";
import rahmen from "../../apps/web/src/lib/texte/rahmen.js";
import startseite from "../../apps/web/src/lib/texte/startseite.js";
import geschichte from "../../apps/web/src/lib/texte/geschichte.js";
import gespraech from "../../apps/web/src/lib/texte/gespraech.js";
import unterseiten from "../../apps/web/src/lib/texte/unterseiten.js";
import kundenbereich from "../../apps/web/src/lib/texte/kundenbereich.js";
import minuten from "../../apps/web/src/lib/texte/minuten.js";
import bezahlen from "../../apps/web/src/lib/texte/bezahlen.js";

const I18N_SOURCE = new URL("../../apps/web/src/lib/i18n.js", import.meta.url);
const DATEIEN = { rahmen, startseite, geschichte, gespraech, unterseiten, kundenbereich, minuten, bezahlen };
const SPRACHEN = ["en", "de"];
const SCHLUESSEL_IM_QUELLTEXT = /^\s{4}(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*:/gm;

function textTeile(wert) {
  if (typeof wert === "string") return [wert];
  if (Array.isArray(wert)) return wert.flatMap(textTeile);
  if (wert && typeof wert === "object") return Object.values(wert).flatMap(textTeile);
  return [];
}

test("Wörterbuch: Englisch und Deutsch haben genau dieselben Schlüssel, und kein Eintrag ist leer", () => {
  assert.deepEqual(Object.keys(STRINGS.de).sort(), Object.keys(STRINGS.en).sort());
  for (const sprache of SPRACHEN) {
    const leere = Object.entries(STRINGS[sprache]).filter(([, wert]) => textTeile(wert).join("").trim() === "");
    assert.deepEqual(leere, [], `STRINGS.${sprache} hat leere Einträge`);
  }
});

function schluesselDesAltenWoerterbuchsInI18n() {
  const quelltext = readFileSync(I18N_SOURCE, "utf8");
  return new Set([...quelltext.matchAll(SCHLUESSEL_IM_QUELLTEXT)].map((treffer) => treffer[1] ?? treffer[2] ?? treffer[3]));
}

test("Jeder Text aus den Textdateien steht unverändert im Wörterbuch der Website", () => {
  for (const [bereich, inhalt] of Object.entries(DATEIEN)) {
    for (const sprache of SPRACHEN) {
      const imWoerterbuch = Object.fromEntries(Object.keys(inhalt[sprache]).map((key) => [key, STRINGS[sprache][key]]));
      assert.deepEqual(imWoerterbuch, inhalt[sprache], `texte/${bereich}.js auf ${sprache}: Die Datei ist nicht geladen, oder eine andere Datei setzt denselben Schlüssel mit anderem Text`);
    }
  }
});

test("Kein Schlüssel aus den Textdateien steht zusätzlich im alten Wörterbuch in i18n.js, dessen Text sonst niemand mehr sähe", () => {
  const alt = schluesselDesAltenWoerterbuchsInI18n();
  assert.ok(alt.has("ckTitle") && alt.has("skip"), "das alte Wörterbuch in i18n.js wurde nicht gelesen - die Prüfung sucht nichts");
  for (const [bereich, inhalt] of Object.entries(DATEIEN)) {
    const doppelt = SPRACHEN.flatMap((sprache) => Object.keys(inhalt[sprache])).filter((key) => alt.has(key));
    assert.deepEqual(doppelt, [], `Schlüssel aus texte/${bereich}.js stehen auch in i18n.js`);
  }
});
