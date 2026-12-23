import assert from "node:assert/strict";
import { test } from "node:test";

import { pruefeUebersetzung } from "../../src/anrufe/eingang.ts";
import { BEGRUESSUNG_BESTAND } from "../../src/i18n/locales.ts";

test("Begrüßungsbestand: Englisch ist die Vorlage, Deutsch und Französisch sind vorbefüllt", () => {
  assert.equal(BEGRUESSUNG_BESTAND.name, "begruessung");
  assert.ok(BEGRUESSUNG_BESTAND.schluessel.includes("Hello, this is Hermes."));
  assert.deepEqual(Object.keys(BEGRUESSUNG_BESTAND.vorbefuellt).sort(), ["de", "fr"]);
});

for (const sprache of ["de", "fr"]) {
  test(`Begrüßungsbestand ${sprache}: die vorbefüllten Sätze bestehen die Prüfung einer Übersetzung`, () => {
    const vorbefuellt = BEGRUESSUNG_BESTAND.vorbefuellt[sprache];
    const geprueft = pruefeUebersetzung(BEGRUESSUNG_BESTAND.schluessel, vorbefuellt);
    assert.notEqual(geprueft, null);
    assert.deepEqual(Object.keys(geprueft).sort(), [...BEGRUESSUNG_BESTAND.schluessel].sort());
  });
}

const OWNER_SATZ = BEGRUESSUNG_BESTAND.schluessel.find((satz) => satz.includes("{owner}"));

const GEGENPROBEN = [
  ["ein Satz ohne {owner}", (texte) => ({ ...texte, [OWNER_SATZ]: texte[OWNER_SATZ].replace("{owner}", "Anna") })],
  ["ein fehlender Satz", (texte) => Object.fromEntries(Object.entries(texte).filter(([schluessel]) => schluessel !== OWNER_SATZ))],
];

for (const [fall, verderben] of GEGENPROBEN) {
  test(`Begrüßungsbestand: ${fall} ist keine gültige Übersetzung`, () => {
    assert.ok(OWNER_SATZ, "die Vorlage enthält einen Satz mit {owner}");
    const verdorben = verderben(BEGRUESSUNG_BESTAND.vorbefuellt.de);
    assert.equal(pruefeUebersetzung(BEGRUESSUNG_BESTAND.schluessel, verdorben), null);
  });
}
