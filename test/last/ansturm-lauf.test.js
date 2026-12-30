import assert from "node:assert/strict";
import test from "node:test";

import { COMMIT, gemessen, gescheitertNachDerMessung, gescheitertVorDerMessung, GROESSE, nachtlaufMit, neuerNachtlauf, NICHTS_ABGELEGT, ueberDurchgang, ungueltig } from "./ansturm-lauf-welt.js";

const GUELTIG = /(?<!un)gültig/i;
const STAPELZEILE = /^\s+at .+:\d+:\d+\)?$/m;
const UEBERLASTET = "Lasttreiber mit 92 % CPU";
const NIEMAND = { nichtGemessen: "kein Käufer kam an" };

function nenntAlle(text, erwartet) {
  const fehlend = erwartet.filter((wort) => !new RegExp(`(?<![\\d,])${wort}(?!,?\\d)`).test(text));
  assert.deepEqual(fehlend, [], `das fehlt in: ${text}`);
}

test("Nach fünf gültigen Durchgängen steht auf der Seite, wie viele Käufer im Durchschnitt ankamen, und je Durchgang Ankunft, Wartezeit und Rufnummern", async () => {
  const andereZeiten = { wartezeitMs: { durchschnitt: 6200, p95: 21_000 }, rufnummern: { anzahl: 920, alleNachMs: 95_000 } };
  const { rot, seite, ausgabe } = await nachtlaufMit(gemessen(900), gemessen(910), gemessen(920, andereZeiten), gemessen(905), gemessen(915));
  assert.equal(rot, false, ausgabe);
  assert.match(seite, /Im Durchschnitt kamen 910 von 1000 Käufern angemeldet in ihrem Konto an/);
  nenntAlle(ueberDurchgang(seite, 1), ["900", "4 s", "8,5 s", "143 s"]);
  nenntAlle(ueberDurchgang(seite, 3), ["920", "6,2 s", "21 s", "95 s"]);
  for (const nummer of [1, 2, 3, 4, 5]) assert.match(ueberDurchgang(seite, nummer), GUELTIG);
  assert.doesNotMatch(ausgabe, /::warning/);
});

test("Kommt in keinem Durchgang ein Käufer an, ist der Lauf gültig und grün, und Wartezeit und Rufnummern sind nicht gemessen", async () => {
  const niemand = gemessen(0, { wartezeitMs: NIEMAND, rufnummern: NIEMAND });
  const { rot, seite, ausgabe } = await nachtlaufMit(niemand, niemand, niemand, niemand, niemand);
  assert.equal(rot, false, ausgabe);
  assert.match(seite, /Im Durchschnitt kamen 0 von 1000 Käufern angemeldet in ihrem Konto an/);
  assert.match(ueberDurchgang(seite, 1), /nicht gemessen \(kein Käufer kam an\)/);
});

test("Haben in einem Durchgang nicht alle Angekommenen eine Rufnummer, steht dort, wie viele eine haben", async () => {
  const { seite } = await nachtlaufMit(gemessen(900), gemessen(910, { rufnummern: { anzahl: 907, alleNachMs: null } }), gemessen(920), gemessen(905), gemessen(915));
  assert.match(ueberDurchgang(seite, 2), /907 von 910/);
});

test("Sind nur 2 von 5 Durchgängen gültig, beginnt die Seite damit, der Lauf zeigt eine Warnung und ist nicht rot", async () => {
  const { rot, seite, ausgabe } = await nachtlaufMit(gemessen(900), ungueltig(10, UEBERLASTET), gemessen(910), ungueltig(10, UEBERLASTET), ungueltig(10, UEBERLASTET));
  assert.equal(rot, false, ausgabe);
  assert.match(seite, /^Ungültig: nur 2 von 5 Durchgängen sind gültig/);
  assert.match(ausgabe, /^::warning.*nur 2 von 5 Durchgängen sind gültig/m);
  nenntAlle(ueberDurchgang(seite, 2), ["10", UEBERLASTET]);
});

test("Zwei ungültige Durchgänge stehen mit ihrem Grund da, zählen nicht im Durchschnitt und machen den Lauf nicht ungültig", async () => {
  const { rot, seite, ausgabe } = await nachtlaufMit(gemessen(900), ungueltig(10, UEBERLASTET), gemessen(910), ungueltig(10, UEBERLASTET), gemessen(920));
  assert.equal(rot, false, ausgabe);
  assert.match(seite, /Im Durchschnitt kamen 910 von 1000 Käufern/);
  assert.doesNotMatch(seite, /^Ungültig/);
  nenntAlle(ueberDurchgang(seite, 4), ["10", UEBERLASTET]);
});

for (const [fall, dateien, grund] of [
  ["kam Postgres nicht hoch", gescheitertVorDerMessung("Postgres ist nach 120 s nicht bereit"), /Postgres ist nach 120 s nicht bereit/],
  ["scheiterte er nach der Messung beim Abbau", gescheitertNachDerMessung(333, "Container lässt sich nicht entfernen"), /Container lässt sich nicht entfernen/],
  ["wurde er abgebrochen, bevor er einen Grund schrieb", { "bericht.md": "" }, /hat nichts abgelegt/],
  ["endete er vor dem Programm", NICHTS_ABGELEGT, /hat nichts abgelegt/],
]) {
  test(`Hat Durchgang 3 kein Ergebnis, denn ${fall}, ist der Lauf rot, nennt ihn mit dem Grund und zeigt die übrigen vier`, async () => {
    const { rot, seite, laufJson } = await nachtlaufMit(gemessen(900), gemessen(910), dateien, gemessen(905), gemessen(925));
    assert.equal(rot, true, "ein Durchgang ohne Ergebnis macht den Lauf rot");
    assert.match(ueberDurchgang(seite, 3), grund);
    assert.doesNotMatch(seite, /333/, "aus dem Bericht steht nur der Grund auf der Seite, keine Zahl des gescheiterten Durchgangs");
    assert.match(seite, /Im Durchschnitt kamen 910 von 1000 Käufern/);
    for (const [nummer, angekommen] of [[1, "900"], [2, "910"], [4, "905"], [5, "925"]]) nenntAlle(ueberDurchgang(seite, nummer), [angekommen]);
    assert.ok(laufJson, "auch am roten Lauf liegt lauf.json im Artefakt lasttest-ansturm");
  });
}

test("Hat nur Durchgang 4 etwas abgelegt, stehen seine Zahlen bei Durchgang 4, und bei den anderen steht, dass sie nichts abgelegt haben", async () => {
  const { rot, seite } = await nachtlaufMit(NICHTS_ABGELEGT, NICHTS_ABGELEGT, NICHTS_ABGELEGT, gemessen(900), NICHTS_ABGELEGT);
  assert.equal(rot, true, "vier Durchgänge haben kein Ergebnis");
  nenntAlle(ueberDurchgang(seite, 4), ["900"]);
  assert.doesNotMatch(ueberDurchgang(seite, 4), /hat nichts abgelegt/);
  for (const nummer of [1, 2, 3, 5]) assert.match(ueberDurchgang(seite, nummer), /hat nichts abgelegt/);
});

test("Hat kein Durchgang etwas abgelegt, ist der Lauf rot und sagt das zu jedem, statt abzustürzen", async () => {
  const { rot, seite, ausgabe } = await nachtlaufMit(NICHTS_ABGELEGT, NICHTS_ABGELEGT, NICHTS_ABGELEGT, NICHTS_ABGELEGT, NICHTS_ABGELEGT);
  assert.equal(rot, true, "ohne Ergebnis ist der Lauf rot");
  assert.match(seite, /^Ungültig: nur 0 von 5 Durchgängen sind gültig/);
  for (const nummer of [1, 2, 3, 4, 5]) assert.match(ueberDurchgang(seite, nummer), /hat nichts abgelegt/);
  assert.doesNotMatch(ausgabe, STAPELZEILE, "die Meldung ist ein Satz und kein Absturz");
});

test("Startet jemand den gescheiterten Durchgang neu, zählt sein neues Ergebnis, und der Lauf wird grün", async () => {
  const lauf = neuerNachtlauf();
  for (const [stelle, dateien] of [gemessen(900), gemessen(910), gescheitertVorDerMessung("Postgres ist nach 120 s nicht bereit"), gemessen(905), gemessen(915)].entries()) await lauf.miss(stelle + 1, dateien);
  assert.equal((await lauf.fasseZusammen()).rot, true, "der erste Versuch ist rot");
  await lauf.miss(3, gemessen(920));
  const { rot, seite, ausgabe, laufJson } = await lauf.fasseZusammen();
  assert.equal(rot, false, ausgabe);
  assert.match(seite, /Im Durchschnitt kamen 910 von 1000 Käufern/);
  assert.deepEqual(laufJson.durchgaenge.map(({ angekommen }) => angekommen), [900, 910, 920, 905, 915]);
});

test("Am Lauf liegt lauf.json mit Commit, Größe, Zahl der Käufer und den fünf Durchgängen", async () => {
  const { laufJson } = await nachtlaufMit(gemessen(900), ungueltig(10, UEBERLASTET), gemessen(920), gemessen(905), gemessen(915));
  assert.ok(laufJson, "das Artefakt lasttest-ansturm enthält lauf.json");
  const { commit, groesse, kaeufer, durchgaenge } = laufJson;
  assert.deepEqual({ commit, groesse, kaeufer }, { commit: COMMIT, groesse: GROESSE, kaeufer: 1000 });
  assert.deepEqual(durchgaenge.map(({ durchgang, gueltig, angekommen }) => ({ durchgang, gueltig, angekommen })), [
    { durchgang: 1, gueltig: true, angekommen: 900 },
    { durchgang: 2, gueltig: false, angekommen: 10 },
    { durchgang: 3, gueltig: true, angekommen: 920 },
    { durchgang: 4, gueltig: true, angekommen: 905 },
    { durchgang: 5, gueltig: true, angekommen: 915 },
  ]);
});
