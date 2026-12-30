import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as ansturmErgebnis from "../../scripts/last/ansturm-ergebnis.mjs";
import * as belegzeilen from "../../scripts/last/ergebnis.js";
import { laufeMitDateien } from "../../scripts/last/lauf.mjs";
import { nenntZahl, ressourcenTabelle } from "./ressourcen-welt.js";

const { beschreibeAnsturm, fasseAnsturmZusammen } = ansturmErgebnis;
const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe.mjs", import.meta.url));
const angekommen = (wartezeitMs, rufnummerNachMs) => ({ angekommen: true, wartezeitMs, rufnummerNachMs });
const gescheitert = (schritt, grund) => ({ angekommen: false, schritt, grund });
const ABGEWIESEN = "abgewiesen (HTTP 429)";
const GESCHEITERT = Object.freeze(gescheitert("Kasse öffnen", ABGEWIESEN));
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

const PRODUKTIONSGROESSE = Object.freeze({ server: { anzahl: 2, cpu: 0.5, speicherMb: 512 }, datenbank: { cpu: 0.1, speicherMb: 256 } });
const anteil = (durchschnittProzent, hoechstProzent) => ({ durchschnitt: 1, hoechst: 1, einheit: "", durchschnittProzent, hoechstProzent });
const spanne = (durchschnitt, hoechst) => ({ durchschnitt, hoechst, messungen: 6 });
const LEITUNGEN = Object.freeze({ belegt: spanne(0, 0), moeglich: spanne(500, 500) });
const RESSOURCEN = Object.freeze({
  server: { cpu: anteil(41, 97), speicher: anteil(52, 63), eventloopP99Ms: spanne(21, 188), dbPoolWartend: spanne(3, 14), warteschlangeAlterS: spanne(12, 57), versaeumteFristen: { wert: 0 }, abgelehnteAnrufe: { wert: 0 } },
  leitungsplaetze: { telnyx: LEITUNGEN, elevenlabs: LEITUNGEN },
  datenbank: { cpu: anteil(88, 99), speicher: anteil(71, 76), verbindungenOffen: spanne(18, 24), verbindungenAktiv: spanne(5, 11), groesseBytes: spanne(9_000_000, 9_000_000), verbindungenWartend: spanne(1, 7), laengsteTransaktionS: spanne(1, 2), toteZeilen: spanne(5, 5), abgebrocheneTransaktionen: { wert: 13 }, deadlocks: { wert: 2 }, gescheiterteAblesungen: { wert: 0 } },
  ersatz: { cpuProzent: spanne(30, 45), cpuAnzahl: { wert: 1 }, offeneAnfragen: spanne(1, 3), unbekanntePfade: { wert: 0 } },
  lasttreiber: { cpuProzent: spanne(35, 66), verpassteStarts: { wert: 0 } },
});
const MESSUNG = Object.freeze({ gueltig: true, ressourcen: RESSOURCEN });
const WEBSITE_DATEIEN = Object.freeze({ dateienJeKaeufer: 54, dateienAusZwischenspeicher: 43 });
const NICHTS_ABGEWIESEN = Object.freeze({ abgewieseneStripeMeldungen: 0, abgewieseneStripeAufrufe: 0 });
const text = (belege, abgewiesene = {}) => beschreibeAnsturm({ ...fasseAnsturmZusammen(nummeriert(belege), belege.length), groesse: PRODUKTIONSGROESSE, ...MESSUNG, ...WEBSITE_DATEIEN, ...NICHTS_ABGEWIESEN, ...abgewiesene });

test("Der Text für den Betreiber nennt Ankunft, Wartezeit, Rufnummern und abgewiesene Stripe-Meldungen, auch wenn es keine gab", () => {
  const seite = text([angekommen(1000, 20_000), angekommen(3000, 95_000), angekommen(8000, 143_000)]);
  assert.match(seite, /3 von 3 Käufern kamen angemeldet in ihrem Konto an/);
  assert.match(seite, /Durchschnitt 4(,0)? s\b.*p95 8(,0)? s\b/s);
  assert.match(seite, /alle nach 143 s\b/);
  assert.match(seite, /Abgewiesene Stripe-Meldungen: 0\b/);
});

test("Weist Hermes Stripe-Meldungen ab, nennt der Text ihre Zahl", () => {
  assert.match(text([angekommen(1000, 20_000)], { abgewieseneStripeMeldungen: 7 }), /Abgewiesene Stripe-Meldungen: 7\b/);
});

for (const [fall, abgewieseneStripeAufrufe, erwartet] of [
  ["gab es keine, steht dort 0", 0, "Abgewiesene Stripe-Aufrufe: 0\n"],
  ["waren es 7, steht dort 7", 7, "Abgewiesene Stripe-Aufrufe: 7\n"],
  ["ließen sie sich nicht abfragen, steht dort „nicht gemessen“ mit Grund", { nichtGemessen: "ersatz_nicht_erreichbar" }, "Abgewiesene Stripe-Aufrufe: nicht gemessen (ersatz_nicht_erreichbar)\n"],
]) {
  test(`Der Text nennt die Aufrufe von Hermes, die der Ersatz-Server wegen der Grenzen von Stripe abgewiesen hat: ${fall}`, () => {
    const seite = text([angekommen(1000, 20_000)], { abgewieseneStripeAufrufe });
    assert.ok(seite.includes(erwartet), `erwartet ist „${erwartet.trim()}“, da steht:\n${seite}`);
  });
}

test("Ließ sich die Zahl der abgewiesenen Stripe-Meldungen nicht abfragen, steht im Text „nicht gemessen“ mit Grund, und die Zahlen der Käufer bleiben stehen", () => {
  const seite = text([angekommen(1000, 20_000)], { abgewieseneStripeMeldungen: { nichtGemessen: "ersatz_nicht_erreichbar" } });
  assert.match(seite, /Abgewiesene Stripe-Meldungen: nicht gemessen \(ersatz_nicht_erreichbar\)/);
  assert.match(seite, /1 von 1 Käufern kamen angemeldet in ihrem Konto an/);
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

for (const [antwort, grund] of [
  [{ status: 429 }, "abgewiesen (HTTP 429)"],
  [{ status: 500 }, "Serverfehler (HTTP 500)"],
  [{ status: 503 }, "Serverfehler (HTTP 503)"],
  [{ status: 404 }, "unerwartete Antwort (HTTP 404)"],
  [{ status: 0, fehlercode: 1050 }, "Zeitüberschreitung"],
  [{ status: 0, fehlercode: 1212 }, "keine Verbindung (1212)"],
]) {
  test(`Grund für einen gescheiterten Käufer: ${JSON.stringify(antwort)} heißt „${grund}“`, () => {
    assert.equal(belegzeilen.grundFuer(antwort), grund);
  });
}

for (const [fall, belege, kaeufer, erwartet] of [
  ["kommen alle an, ist die Liste leer", [angekommen(1000, 20_000)], 1, []],
  [
    "gleicher Schritt und gleicher Grund zählen zusammen, das Häufigste steht oben",
    [gescheitert("Konto", "Zeitüberschreitung"), gescheitert("Kasse öffnen", ABGEWIESEN), gescheitert("Kasse öffnen", ABGEWIESEN), gescheitert("Kasse öffnen", ABGEWIESEN), gescheitert("Konto", ABGEWIESEN), gescheitert("Konto", ABGEWIESEN)],
    6,
    [
      { schritt: "Kasse öffnen", grund: ABGEWIESEN, anzahl: 3 },
      { schritt: "Konto", grund: ABGEWIESEN, anzahl: 2 },
      { schritt: "Konto", grund: "Zeitüberschreitung", anzahl: 1 },
    ],
  ],
  [
    "bei gleicher Zahl steht der frühere Schritt des Kaufs oben",
    [gescheitert("Konto", ABGEWIESEN), gescheitert("Rückkehr", ABGEWIESEN), gescheitert("Bezahlen", ABGEWIESEN), gescheitert("Zustimmen", ABGEWIESEN), gescheitert("Kasse öffnen", ABGEWIESEN), gescheitert("Website", ABGEWIESEN)],
    6,
    ["Website", "Kasse öffnen", "Zustimmen", "Bezahlen", "Rückkehr", "Konto"].map((schritt) => ({ schritt, grund: ABGEWIESEN, anzahl: 1 })),
  ],
  [
    "Käufer, von denen der Lasttreiber nichts meldet, stehen als „ohne Ergebnis“ dabei",
    [angekommen(1000, 20_000), gescheitert("Bezahlen", "Zeitüberschreitung")],
    4,
    [
      { grund: "ohne Ergebnis", anzahl: 2 },
      { schritt: "Bezahlen", grund: "Zeitüberschreitung", anzahl: 1 },
    ],
  ],
  ["ein angekommener Käufer ohne Rufnummer ist nicht gescheitert", [angekommen(1000, 20_000), angekommen(1000)], 2, []],
]) {
  test(`Gescheiterte Käufer: ${fall}`, () => {
    assert.deepEqual(fasseAnsturmZusammen(nummeriert(belege), kaeufer).gescheitert, erwartet);
  });
}

test("Meldet der Lasttreiber keinen einzigen Käufer, ist die Messung gescheitert und nicht „0 von 3 angekommen“", async () => {
  await assert.rejects(laufeMitDateien([process.execPath, K6_ATTRAPPE], { kaeufer: 3, ergebnis: { verpassteStarts: 0 } }), /Der Lasttreiber hat keinen der 3 Käufer gemeldet/);
});

test("Scheitern Käufer, nennt der Text Schritt, Grund und Zahl", () => {
  const seite = text([gescheitert("Kasse öffnen", ABGEWIESEN), gescheitert("Rückkehr", "nicht angemeldet (sub=pending)"), gescheitert("Kasse öffnen", ABGEWIESEN), angekommen(1000, 20_000)]);
  assert.match(seite, /Kasse öffnen: abgewiesen \(HTTP 429\)[^\n\d]*2\b/);
  assert.match(seite, /Rückkehr: nicht angemeldet \(sub=pending\)[^\n\d]*1\b/);
});

test("Fehlt von Käufern jede Meldung, nennt der Text sie „ohne Ergebnis“ und erfindet keinen Schritt", () => {
  const ergebnis = fasseAnsturmZusammen(nummeriert([angekommen(1000, 20_000)]), 3);
  const seite = beschreibeAnsturm({ ...ergebnis, groesse: PRODUKTIONSGROESSE, ...MESSUNG, ...WEBSITE_DATEIEN, ...NICHTS_ABGEWIESEN });
  assert.match(seite, /ohne Ergebnis[^\n\d]*2\b/);
  assert.doesNotMatch(seite, /undefined|null/);
});

for (const [fall, belege, erwartet] of [
  ["lädt alles, sind es 0", [angekommen(1000, 20_000), angekommen(1000, 20_000)], 0],
  ["zählen die von angekommenen und von gescheiterten Käufern zusammen", [{ ...angekommen(1000, 20_000), gescheiterteLadevorgaenge: 2 }, angekommen(1000, 20_000), { ...gescheitert("Website", ABGEWIESEN), gescheiterteLadevorgaenge: 5 }], 7],
]) {
  test(`Gescheiterte Ladevorgänge der Website: ${fall}`, () => {
    assert.equal(fasseAnsturmZusammen(nummeriert(belege), belege.length).gescheiterteLadevorgaenge, erwartet);
  });
}

test("Der Text nennt die Dateien der Website je Käufer, wie viele davon nicht von Hermes kommen, und die gescheiterten Ladevorgänge", () => {
  const seite = text([{ ...angekommen(1000, 20_000), gescheiterteLadevorgaenge: 3 }]);
  assert.match(seite, /Dateien der Website je Käufer: 54, davon 43 wie in der Produktion aus dem Zwischenspeicher und nicht von Hermes$/m);
  assert.match(seite, /Gescheiterte Ladevorgänge: 3\b/);
});

for (const [fall, groesse, erwartet] of [
  ["zwei Server und eine kleine Datenbank", PRODUKTIONSGROESSE, "Größe: 2 Server mit je 0,5 CPU und 512 MB, Datenbank mit 0,1 CPU und 256 MB"],
  ["ein Server", { server: { anzahl: 1, cpu: 2, speicherMb: 4096 }, datenbank: { cpu: 0.5, speicherMb: 1024 } }, "Größe: 1 Server mit 2 CPU und 4096 MB, Datenbank mit 0,5 CPU und 1024 MB"],
]) {
  test(`Der Text nennt die gemessene Größe: ${fall}`, () => {
    const seite = beschreibeAnsturm({ ...fasseAnsturmZusammen([angekommen(1000, 20_000)], 1), groesse, ...MESSUNG, ...WEBSITE_DATEIEN, ...NICHTS_ABGEWIESEN });
    assert.ok(seite.includes(erwartet), `erwartet ist „${erwartet}“, da steht:\n${seite}`);
  });
}

test("Der Text zeigt für Server und Datenbank die Tabelle „Ressourcen“ der übrigen Testarten", () => {
  const { ueberschrift, server, datenbank } = ressourcenTabelle(text([angekommen(1000, 20_000)]));
  assert.match(ueberschrift ?? "", /Ressourcen/);
  for (const zahl of [97, 41, 63, 52, 188]) nenntZahl(server().auslastung, zahl);
  for (const zahl of [14, 57]) nenntZahl(server().stau, zahl);
  for (const zahl of [99, 88, 76, 71, 24, 11]) nenntZahl(datenbank().auslastung, zahl);
  nenntZahl(datenbank().stau, 7);
  for (const zahl of [13, 2]) nenntZahl(datenbank().fehler, zahl);
});

const UNGUELTIG = Object.freeze({ gueltig: false, grund: "Ersatz-Server mit 91 % CPU über 80 %" });
const ergebnisMit = (messung) => ({ ...fasseAnsturmZusammen([angekommen(1000, 20_000)], 1), groesse: PRODUKTIONSGROESSE, ...MESSUNG, ...messung, ...WEBSITE_DATEIEN, ...NICHTS_ABGEWIESEN });

test("Reichte der Rechner nicht aus, beginnt der Text mit „Ungültig“ und dem Grund, und die Zahlen bleiben lesbar", () => {
  const seite = beschreibeAnsturm(ergebnisMit(UNGUELTIG));
  assert.ok(seite.startsWith("Ungültig: Ersatz-Server mit 91 % CPU über 80 %\n"), `das steht in der ersten Zeile, war:\n${seite}`);
  assert.match(seite, /1 von 1 Käufern kamen angemeldet in ihrem Konto an/);
  ressourcenTabelle(seite).server();
});

test("Ein gültiger Lauf erwähnt keine Ungültigkeit", () => {
  assert.doesNotMatch(beschreibeAnsturm(ergebnisMit({})), /ungültig/i);
});

for (const [fall, messung, erwartet] of [
  ["Ein ungültiger Lauf zeigt bei GitHub genau eine Warnung mit dem Grund", UNGUELTIG, ["Ungültig: Ersatz-Server mit 91 % CPU über 80 %"]],
  ["Ein gültiger Lauf zeigt bei GitHub keine Warnung", {}, []],
]) {
  test(fall, () => {
    const zeilen = [];
    ansturmErgebnis.meldeAnsturm(ergebnisMit(messung), { seite: () => undefined, ausgabe: (text) => zeilen.push(...text.split("\n")) });
    assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith("::")).map((zeile) => zeile.replace(/^::warning[^:]*::/, "")), erwartet);
  });
}

test("Die Seite des Laufs bekommt den ganzen Text", () => {
  const seiten = [];
  ansturmErgebnis.meldeAnsturm(ergebnisMit(UNGUELTIG), { seite: (text) => seiten.push(text), ausgabe: () => undefined });
  assert.equal(seiten.join(""), beschreibeAnsturm(ergebnisMit(UNGUELTIG)));
});
