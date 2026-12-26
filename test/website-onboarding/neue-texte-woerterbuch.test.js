import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { STRINGS } from "../../apps/web/src/lib/i18n.js";
import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN } from "../../apps/web/src/lib/subscribe.js";
import rahmen from "../../apps/web/src/lib/texte/rahmen.js";
import startseite from "../../apps/web/src/lib/texte/startseite.js";
import geschichte from "../../apps/web/src/lib/texte/geschichte.js";
import gespraech from "../../apps/web/src/lib/texte/gespraech.js";
import unterseiten from "../../apps/web/src/lib/texte/unterseiten.js";
import kundenbereich from "../../apps/web/src/lib/texte/kundenbereich.js";
import bezahlen from "../../apps/web/src/lib/texte/bezahlen.js";

process.env.PUBLIC_GATEWAY_URL ??= "https://gateway.example";
const { WIDERRUF_LABEL } = await import("../../apps/web/src/lib/widerruf.js");

const I18N_SOURCE = new URL("../../apps/web/src/lib/i18n.js", import.meta.url);
const DATEIEN = { rahmen, startseite, geschichte, gespraech, unterseiten, kundenbereich, bezahlen };
const BEREICHE = Object.keys(DATEIEN);
const SPRACHEN = ["en", "de"];
const RECHTS_WORTLAUT = [CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN, WIDERRUF_LABEL.de, WIDERRUF_LABEL.en];
const SCHLUESSEL_IM_QUELLTEXT = /^\s{4}(?:"([^"]+)"|'([^']+)'|([A-Za-z_$][\w$]*))\s*:/gm;

function datei(bereich) {
  const inhalt = DATEIEN[bereich];
  for (const sprache of SPRACHEN) {
    assert.equal(typeof inhalt?.[sprache], "object", `texte/${bereich}.js exportiert kein ${sprache}-Objekt`);
  }
  return inhalt;
}

function schluessel(inhalt) {
  return [...new Set(SPRACHEN.flatMap((sprache) => Object.keys(inhalt[sprache])))];
}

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

test("§ 312k: Der Wortlaut des Kündigungsknopfs steht in keinem deutschen Text des Wörterbuchs", () => {
  const treffer = Object.entries(STRINGS.de).filter(([, wert]) => textTeile(wert).some((teil) => teil.includes(CANCEL_BUTTON_LABEL)));
  assert.deepEqual(treffer, [], "Der gesetzlich vorgegebene Wortlaut darf nicht übersetzbar im Wörterbuch stehen");
});

function schluesselDesAltenWoerterbuchsInI18n() {
  const quelltext = readFileSync(I18N_SOURCE, "utf8");
  return new Set([...quelltext.matchAll(SCHLUESSEL_IM_QUELLTEXT)].map((treffer) => treffer[1] ?? treffer[2] ?? treffer[3]));
}

for (const bereich of BEREICHE) {
  test(`texte/${bereich}.js: jeder Schlüssel steht in beiden Sprachen und so im Wörterbuch STRINGS`, () => {
    const inhalt = datei(bereich);
    for (const key of schluessel(inhalt)) {
      for (const sprache of SPRACHEN) {
        assert.ok(key in inhalt[sprache], `texte/${bereich}.js: „${key}“ fehlt auf ${sprache}`);
        assert.deepEqual(STRINGS[sprache][key], inhalt[sprache][key], `STRINGS.${sprache}["${key}"] ist nicht der Text aus texte/${bereich}.js`);
      }
    }
  });

  test(`texte/${bereich}.js: kein Wert enthält den Wortlaut von Kündigen (§ 312k) oder Widerruf`, () => {
    const inhalt = datei(bereich);
    for (const sprache of SPRACHEN) {
      for (const [key, wert] of Object.entries(inhalt[sprache])) {
        const treffer = RECHTS_WORTLAUT.filter((wortlaut) => textTeile(wert).some((teil) => teil.toLowerCase().includes(wortlaut.toLowerCase())));
        assert.deepEqual(treffer, [], `texte/${bereich}.js ${sprache}.${key}: Rechtswortlaut gehört in die benannte Konstante, nicht ins Wörterbuch`);
      }
    }
  });
}

test("Kein Schlüssel wird von zwei Textdateien oder zusätzlich vom alten Wörterbuch gesetzt", () => {
  const alt = schluesselDesAltenWoerterbuchsInI18n();
  assert.ok(alt.has("ckTitle") && alt.has("skip"), "das alte Wörterbuch in i18n.js wurde nicht gelesen - die Prüfung sucht nichts");
  const herkunft = new Map();
  for (const bereich of BEREICHE) {
    for (const key of schluessel(datei(bereich))) {
      assert.ok(!alt.has(key), `„${key}“ aus texte/${bereich}.js steht schon im alten Wörterbuch in i18n.js`);
      assert.ok(!herkunft.has(key), `„${key}“ steht in texte/${herkunft.get(key)}.js und in texte/${bereich}.js`);
      herkunft.set(key, bereich);
    }
  }
});

test("Kopf, Fuß und Seite für unbekannte Adressen haben ihre Texte in rahmen.js und unterseiten.js", () => {
  const rahmen = datei("rahmen");
  const unterseiten = datei("unterseiten");
  for (const sprache of SPRACHEN) {
    assert.ok(Object.keys(rahmen[sprache]).length > 0, `texte/rahmen.js hat keine ${sprache}-Texte für Kopf und Fuß`);
    assert.ok(Object.keys(unterseiten[sprache]).length > 0, `texte/unterseiten.js hat keine ${sprache}-Texte für die Seite unbekannter Adressen`);
  }
});
