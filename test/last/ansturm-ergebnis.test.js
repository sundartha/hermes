import assert from "node:assert/strict";
import test from "node:test";

import { beschreibeAnsturm, fasseAnsturmZusammen } from "../../scripts/last/ansturm-ergebnis.mjs";

const angekommen = (wartezeitMs, rufnummerNachMs) => ({ angekommen: true, wartezeitMs, rufnummerNachMs });
const GESCHEITERT = Object.freeze({ angekommen: false });
const nummeriert = (belege) => belege.map((beleg, kaeufer) => ({ kaeufer, ...beleg }));
const ZWANZIG_WARTEZEITEN = Array.from({ length: 20 }, (_, stelle) => (stelle + 1) * 1000);

for (const [fall, wartezeiten, erwartet] of [
  ["1, 2, 3 und 10 Sekunden ergeben im Durchschnitt 4 und als p95 10 Sekunden", [1000, 2000, 3000, 10_000], { durchschnitt: 4000, p95: 10_000 }],
  ["die Reihenfolge der Käufer ändert daran nichts", [10_000, 3000, 1000, 2000], { durchschnitt: 4000, p95: 10_000 }],
  ["bei 20 Käufern mit 1 bis 20 Sekunden ist p95 der 19. Wert, nicht der höchste", ZWANZIG_WARTEZEITEN, { durchschnitt: 10_500, p95: 19_000 }],
]) {
  test(`Wartezeit nach dem Bezahlen: ${fall}`, () => {
    const { wartezeitMs } = fasseAnsturmZusammen(nummeriert(wartezeiten.map((wartezeit) => angekommen(wartezeit, 20_000))), wartezeiten.length);
    assert.deepEqual(wartezeitMs, erwartet);
  });
}

test("Ein gescheiterter Käufer zählt nicht als angekommen und verändert die Wartezeit nicht", () => {
  const ergebnis = fasseAnsturmZusammen(nummeriert([angekommen(1000, 20_000), GESCHEITERT, angekommen(3000, 95_000)]), 3);
  assert.deepEqual({ kaeufer: ergebnis.kaeufer, angekommen: ergebnis.angekommen, wartezeitMs: ergebnis.wartezeitMs }, { kaeufer: 3, angekommen: 2, wartezeitMs: { durchschnitt: 2000, p95: 3000 } });
});

test("Ein Käufer, von dem der Lasttreiber nichts meldet, fehlt bei den Angekommenen, aber nicht bei den Käufern", () => {
  const { kaeufer, angekommen: anzahl } = fasseAnsturmZusammen(nummeriert([angekommen(1000, 20_000), angekommen(1000, 20_000)]), 3);
  assert.deepEqual({ kaeufer, angekommen: anzahl }, { kaeufer: 3, angekommen: 2 });
});

for (const [fall, belege, erwartet] of [
  ["nach 20, 143 und 95 Sekunden heißt: alle nach 143 Sekunden", [angekommen(1000, 20_000), angekommen(1000, 143_000), angekommen(1000, 95_000)], { anzahl: 3, alleNachMs: 143_000 }],
  ["fehlt eine von dreien, gibt es keine Zeit für alle", [angekommen(1000, 20_000), angekommen(1000), angekommen(1000, 95_000)], { anzahl: 2, alleNachMs: null }],
  ["„alle“ sind die angekommenen Käufer, ein gescheiterter wartet auf keine", [angekommen(1000, 20_000), GESCHEITERT, angekommen(1000, 95_000)], { anzahl: 2, alleNachMs: 95_000 }],
]) {
  test(`Rufnummern: ${fall}`, () => {
    assert.deepEqual(fasseAnsturmZusammen(nummeriert(belege), belege.length).rufnummern, erwartet);
  });
}

test("Kommt niemand an, sind Wartezeit und Rufnummern nicht gemessen statt 0", () => {
  const { angekommen: anzahl, wartezeitMs, rufnummern } = fasseAnsturmZusammen(nummeriert([GESCHEITERT, GESCHEITERT, GESCHEITERT]), 3);
  assert.equal(anzahl, 0);
  assert.deepEqual({ wartezeitMs: Object.keys(wartezeitMs), rufnummern: Object.keys(rufnummern) }, { wartezeitMs: ["nichtGemessen"], rufnummern: ["nichtGemessen"] });
});

const text = (belege, abgewieseneStripeMeldungen = 0) => beschreibeAnsturm({ ...fasseAnsturmZusammen(nummeriert(belege), belege.length), abgewieseneStripeMeldungen });

test("Der Text für den Betreiber nennt Ankunft, Wartezeit, Rufnummern und abgewiesene Stripe-Meldungen, auch wenn es keine gab", () => {
  const seite = text([angekommen(1000, 20_000), angekommen(3000, 95_000), angekommen(8000, 143_000)]);
  assert.match(seite, /3 von 3 Käufern kamen angemeldet in ihrem Konto an/);
  assert.match(seite, /Durchschnitt 4(,0)? s\b.*p95 8(,0)? s\b/s);
  assert.match(seite, /alle nach 143 s\b/);
  assert.match(seite, /Abgewiesene Stripe-Meldungen: 0\b/);
});

test("Weist Hermes Stripe-Meldungen ab, nennt der Text ihre Zahl", () => {
  assert.match(text([angekommen(1000, 20_000)], 7), /Abgewiesene Stripe-Meldungen: 7\b/);
});

test("Fehlt nach 60 Minuten eine Rufnummer, nennt der Text die Zahl der Käufer mit Nummer und keine Zeit für alle", () => {
  const seite = text([angekommen(1000, 20_000), angekommen(1000), angekommen(1000, 95_000)]);
  assert.match(seite, /2 von 3 Käufern haben nach 60 Minuten eine Rufnummer/);
  assert.doesNotMatch(seite, /alle nach/);
});

test("Kommt niemand an, steht im Text bei Wartezeit und Rufnummern „nicht gemessen“", () => {
  const seite = text([GESCHEITERT, GESCHEITERT, GESCHEITERT]);
  assert.match(seite, /0 von 3 Käufern kamen angemeldet in ihrem Konto an/);
  assert.equal(seite.match(/nicht gemessen/g)?.length, 2, `beide Angaben sind als nicht gemessen gekennzeichnet:\n${seite}`);
});
