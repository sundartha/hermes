import assert from "node:assert/strict";
import { test } from "node:test";

import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { BLEIBT_BEI_ZWEI, BLEIBT_GROSS, CPU_BEIM_SCHRUMPFEN } from "./skalieren-render.js";
import { laufeBisZumErgebnis, laufeSkalieren } from "./skalieren-welt.js";
import { UNKLARE_STARTMELDUNGEN } from "./unklare-startmeldungen.js";

const GRUEN = Object.freeze({ gruen: true, gruende: [] });
const OHNE_WARTENDEN = /Beenden keines Servers wartete ein Anruf/;
const AUTOSKALIERUNG = `PUT /services/${STAGING_DIENST}/autoscaling`;
const mitMindestens = (min) => ({ enabled: true, min, max: 4, criteria: { cpu: { enabled: true, percentage: 60 }, memory: { enabled: false, percentage: 60 } } });
const EINGEHEND = 0;
const AUSGEHEND = 1;
const ZWEITER_AUSGEHENDER = 2;

const nenntServer = (seite, zahlen) => assert.match(seite, new RegExp(`Server[^\\n]*(?<![\\d,] ?)${zahlen}(?!,? ?\\d)`), `die Seite des Laufs nennt die Serverzahlen ${zahlen}, war:\n${seite}`);

function istRotWegen({ code, urteil }, ...muster) {
  assert.equal(code, 1, `der Lauf ist rot, war: ${JSON.stringify(urteil)}`);
  assert.equal(urteil.gruen, false);
  for (const eines of muster) assert.ok(urteil.gruende.some((grund) => eines.test(grund)), `ein Grund passt auf ${eines}, genannt sind: ${urteil.gruende.join(" | ")}`);
}

test("Skalieren: startet Render während der Last einen dritten Server und nimmt ihn beim Schrumpfen wieder weg, ist der Lauf grün und nennt die Serverzahlen 2, 3, 2", async (t) => {
  const { code, urteil, seite } = await laufeBisZumErgebnis(t);
  assert.deepEqual(urteil, GRUEN);
  assert.equal(code, 0);
  nenntServer(seite, "2, 3, 2");
});

test("Skalieren: läuft der dritte Server nur mitten in einer Stufe, gilt Staging als gewachsen, aber ohne Verkleinern unter wartenden Anrufen ist der Lauf rot", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { server: ({ stufe, minute }) => (stufe === 1 && minute >= 2 && minute < 3 ? 3 : 2) });
  assert.equal(urteil.gruende.length, 1, `genau ein Grund, genannt sind: ${urteil.gruende.join(" | ")}`);
  assert.match(urteil.gruende[0], OHNE_WARTENDEN);
  nenntServer(seite, "2, 3, 2");
});

test("Skalieren: kommt bis zur höchsten Stufe kein Server dazu, ist der Lauf rot mit „Staging ist nicht gewachsen“", async (t) => {
  const { code, urteil, raten } = await laufeBisZumErgebnis(t, { server: BLEIBT_BEI_ZWEI });
  assert.deepEqual(urteil, { gruen: false, gruende: ["Staging ist nicht gewachsen"] });
  assert.equal(code, 1);
  assert.deepEqual(raten, [100, 120, 140, 160, 180, 200], "Anrufe je Minute in jeder Stufe");
});

test("Skalieren: die Stufe, in der ein Server dazukommt, läuft noch einmal, und mit drei Servern und einer Datenbank bei 85 % endet der Anstieg", async (t) => {
  const { raten } = await laufeBisZumErgebnis(t, { datenbankProzent: 85 });
  assert.deepEqual(raten, [100, 100]);
});

test("Skalieren: Render bekommt vor der ersten Last genau einen Auftrag: zwei bis vier Server, Ziel 60 % CPU, Arbeitsspeicher zählt nicht", async (t) => {
  const { stufen, aenderungen } = await laufeBisZumErgebnis(t);
  const { weg, koerper } = aenderungen[0];
  assert.deepEqual({ weg, koerper }, { weg: AUTOSKALIERUNG, koerper: mitMindestens(2) });
  assert.equal(stufen[0].aenderungenDavor, 1, "der Auftrag ist vor der ersten Last bei Render");
});

for (const [fall, skalierungAntwort, status] of [
  ["lehnt Render das automatische Skalieren mit HTTP 402 ab", () => Response.json({ message: "payment required" }, { status: 402 }), /HTTP 402/],
  [
    "antwortet Render auf das Einschalten nicht",
    () => {
      throw new TypeError("fetch failed");
    },
    /keine Antwort/,
  ],
]) {
  test(`Skalieren: ${fall}, endet der Lauf vor dem ersten Kunden rot und nennt Schritt und Status`, async (t) => {
    const { abbruch, stufen } = await laufeSkalieren(t, { skalierungAntwort });
    assert.match(abbruch?.message ?? "der Lauf endete ohne Abbruch", /^Staging-Lastlauf abgebrochen: .*automatisches Skalieren einschalten/);
    assert.match(abbruch.message, status);
    assert.deepEqual(stufen, [], "es entsteht kein Kunde und kein Anruf");
  });
}

test("Skalieren: gibt Render die laufenden Server einen Takt lang nicht heraus, läuft der Lauf mit der letzten bekannten Zahl weiter", async (t) => {
  const instanzenStoerung = (abruf) => (abruf === 10 ? Response.json({ message: "Server Error" }, { status: 500 }) : undefined);
  const { urteil, seite } = await laufeBisZumErgebnis(t, { instanzenStoerung });
  assert.deepEqual(urteil, GRUEN);
  nenntServer(seite, "2, 3, 2");
});

for (const [fall, faelle, anzahl] of [
  ["endet ein angenommener ausgehender Anruf nicht normal", { [AUSGEHEND]: { endstatus: "failed" } }, 1],
  ["endet ein angenommener eingehender Anruf nicht normal", { [EINGEHEND]: { endstatus: "failed" } }, 1],
  ["antwortet Hermes auf einen Anrufstart mit HTTP 502", { [AUSGEHEND]: { startAntwort: "gateway" } }, 1],
  ["bleibt die Antwort auf einen Anrufstart aus", { [AUSGEHEND]: { startAntwort: "verbindungWeg" } }, 1],
  ["bricht die Antwort auf einen Anrufstart ab", { [AUSGEHEND]: { startAntwort: "abgeschnitten" } }, 1],
  ["meldet Hermes, dass der Anrufstart nicht bestätigt ist", { [AUSGEHEND]: { startFehlertext: UNKLARE_STARTMELDUNGEN.nichtBestaetigt } }, 1],
  ["endet der Start eines eingehenden Anrufs mit HTTP 502", { [EINGEHEND]: { startAntwort: "gateway" } }, 1],
  ["bleibt die Antwort auf den Start eines eingehenden Anrufs aus", { [EINGEHEND]: { startAntwort: "verbindungWeg" } }, 1],
  ["scheitert ein angenommener Anruf und ein anderer schon beim Start", { [AUSGEHEND]: { endstatus: "failed" }, [ZWEITER_AUSGEHENDER]: { startAntwort: "gateway" } }, 2],
]) {
  test(`Skalieren: ${fall}, steigt die Last nicht weiter, und der Lauf ist rot mit ${anzahl} verlorenen Anrufen`, async (t) => {
    const lauf = await laufeBisZumErgebnis(t, { faelle });
    istRotWegen(lauf, new RegExp(`verloren.*\\b${anzahl}\\b|\\b${anzahl}\\b.*verloren`, "i"));
    assert.deepEqual(lauf.raten, [100]);
  });
}

test("Skalieren: sagt Hermes einen Anruf ab, weil alles belegt ist, bleibt der Lauf grün und nennt die Absagen beider Stufen getrennt", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { faelle: { [AUSGEHEND]: { ausgelastet: true } } });
  assert.deepEqual(urteil, GRUEN);
  assert.match(seite, /Absagen[^\n]*\b2\b/);
});

test("Skalieren: die Gespräche dauern 10 Sekunden, damit die Leitungen für 200 Anrufe je Minute reichen", async (t) => {
  const { stufen } = await laufeBisZumErgebnis(t, { faelle: {} });
  assert.deepEqual(stufen[0].anrufe.map(({ dauerMs }) => dauerMs), [10_000, 10_000, 10_000]);
});

test("Skalieren: wurde kein Anruf angenommen, sind verlorene Anrufe nicht gemessen, und der Lauf ist rot", async (t) => {
  const lauf = await laufeBisZumErgebnis(t, { k6: () => ({ verloreneAnrufe: undefined }) });
  istRotWegen(lauf, /verloren.*nicht gemessen/i);
  assert.deepEqual(lauf.raten, [100]);
});

for (const [fall, fehlerquoteProzent, muster] of [
  ["erreicht die Fehlerquote nur in der zweiten Stufe 0,5 %", 0.5, /fehlerquote/i],
  ["ist die Fehlerquote in der zweiten Stufe nicht messbar", undefined, /fehlerquote.*nicht gemessen/i],
]) {
  test(`Skalieren: ${fall}, ist der Lauf rot und nennt das`, async (t) => {
    istRotWegen(await laufeBisZumErgebnis(t, { k6: (stufe) => (stufe === 2 ? { fehlerquoteProzent } : {}) }), muster);
  });
}

test("Skalieren: eine Fehlerquote von 0,49 % in jeder Stufe hält der Lauf aus", async (t) => {
  const { urteil } = await laufeBisZumErgebnis(t, { k6: () => ({ fehlerquoteProzent: 0.49 }) });
  assert.deepEqual(urteil, GRUEN);
});

test("Skalieren: ist eine Route langsamer als ihr Zeitbudget, bleibt der Lauf grün, und die Seite nennt die Route", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { k6: () => ({ routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 1400 }] }) });
  assert.deepEqual(urteil, GRUEN);
  assert.match(seite, /route_place_call/);
});

test("Skalieren: jede Stufe beginnt bei dem Bestandskunden, bei dem die vorige aufhörte, damit kein Kunde an sein Stundenlimit kommt", async (t) => {
  const { stufen } = await laufeBisZumErgebnis(t, { bereiche: [{ ab: 0, kunden: 1000 }] });
  assert.equal(stufen[1].start - stufen[0].start, 500, "die erste Stufe hat 500 Bestandskunden verbraucht");
});

for (const [fall, server, mindestens] of [
  ["am Ende der Stufen drei Server", undefined, 3],
  ["am Ende der Stufen vier Server", ({ stufe, minute }) => (stufe === 1 && minute < 2 ? 2 : 4), 4],
  ["am Ende der Stufen wieder zwei Server", ({ stufe, minute }) => (stufe === 1 && minute >= 2 && minute < 3 ? 3 : 2), 2],
]) {
  test(`Schrumpfen: laufen ${fall}, hält Render mindestens diese Zahl, bis Anrufe warten, und darf nach vier Minuten wieder auf zwei verkleinern`, async (t) => {
    const { schrumpfphasen, aenderungen } = await laufeBisZumErgebnis(t, { server });
    assert.deepEqual(
      aenderungen.map(({ weg, koerper }) => ({ weg, koerper })),
      [mitMindestens(2), mitMindestens(mindestens), mitMindestens(2)].map((koerper) => ({ weg: AUTOSKALIERUNG, koerper })),
    );
    assert.equal(schrumpfphasen[0].aenderungenDavor, 2, "die Zahl ist festgehalten, bevor die Schrumpfphase beginnt");
    const freigabeNachS = (aenderungen[2].um - schrumpfphasen[0].um) / 1000;
    assert.ok(freigabeNachS >= 240 && freigabeNachS <= 250, `die Freigabe kommt 240 bis 250 s nach Beginn der Phase, war ${freigabeNachS} s`);
  });
}

test("Schrumpfen: mit 60 freien Leitungen rufen 68 Kunden gleichzeitig an", async (t) => {
  const { schrumpfphasen } = await laufeBisZumErgebnis(t);
  assert.deepEqual(schrumpfphasen.map(({ gleichzeitigeKunden }) => gleichzeitigeKunden), [68]);
});

test("Schrumpfen: ist Staging nicht gewachsen, entfällt die Phase, und Render bekommt keinen weiteren Auftrag", async (t) => {
  const { schrumpfphasen, aenderungen } = await laufeBisZumErgebnis(t, { server: BLEIBT_BEI_ZWEI });
  assert.deepEqual(schrumpfphasen, []);
  assert.equal(aenderungen.length, 1);
});

test("Schrumpfen: behält Render drei Server, ist der Lauf rot und nennt die Zahl und die CPU der Server in dieser Phase", async (t) => {
  const lauf = await laufeBisZumErgebnis(t, { beimSchrumpfen: { hoechstensNachFreigabe: BLEIBT_GROSS } });
  istRotWegen(lauf, new RegExp(`Staging ist nicht auf zwei Server zurückgegangen, es laufen noch 3\\b.*\\b${CPU_BEIM_SCHRUMPFEN} %`));
});

test("Schrumpfen: steht zu einem verschwundenen Server kein Abschaltsignal im Log, ist der Lauf rot und nennt das", async (t) => {
  const lauf = await laufeBisZumErgebnis(t, { beimSchrumpfen: { logs: () => [] } });
  istRotWegen(lauf, /Zeitpunkt des Beendens fehlt/);
});

test("Schrumpfen: beendet Render einen Server schon kurz vor der Schrumpfphase und einen zweiten, während Anrufe warten, ist der Lauf grün", async (t) => {
  const { urteil, seite } = await laufeBisZumErgebnis(t, { server: ({ stufe, minute }) => (stufe === 1 && minute < 2 ? 2 : 4), beimSchrumpfen: { hoechstensVonBeginnAn: 3 } });
  assert.deepEqual(urteil, GRUEN);
  nenntServer(seite, "2, 4, 3, 2");
});

test("Schrumpfen: gibt Render die laufenden Server einen Takt lang nicht heraus, zählt kein Server als verschwunden, und der Lauf bleibt grün", async (t) => {
  const instanzenStoerung = (abruf) => (abruf === 10 ? Response.json({ message: "Server Error" }, { status: 500 }) : undefined);
  const { urteil } = await laufeBisZumErgebnis(t, { beimSchrumpfen: { instanzenStoerung } });
  assert.deepEqual(urteil, GRUEN);
});

for (const [fall, stufe, phase, muster] of [
  ["gehen nur beim Schrumpfen zwei Anrufe verloren", {}, { verloreneAnrufe: 2 }, /verloren.*\b2\b/i],
  ["bleibt nur beim Schrumpfen ein Anrufstart unklar", {}, { unklareAnrufstarts: 1 }, /verloren.*\b1\b/i],
  ["geht in der Stufe ein Anruf verloren und beim Schrumpfen gehen es zwei", { verloreneAnrufe: 1 }, { verloreneAnrufe: 2 }, /verloren.*\b3\b/i],
  ["sind verlorene Anrufe beim Schrumpfen nicht gemessen", {}, { verloreneAnrufe: undefined }, /verloren.*nicht gemessen/i],
  ["erreicht die Fehlerquote nur beim Schrumpfen 0,5 %", {}, { fehlerquoteProzent: 0.5 }, /fehlerquote/i],
]) {
  test(`Schrumpfen: ${fall}, ist der Lauf rot und nennt das`, async (t) => {
    istRotWegen(await laufeBisZumErgebnis(t, { k6: () => stufe, beimSchrumpfen: { k6: phase } }), muster);
  });
}

for (const [fall, abgelehnter, muster] of [
  ["die Zahl der Server festzuhalten", 2, /festhalten.*HTTP 500/i],
  ["das Verkleinern wieder zu erlauben", 3, /verkleinern.*HTTP 500/i],
]) {
  test(`Schrumpfen: lehnt Render es ab, ${fall}, endet der Lauf mit seinen Messwerten rot und nennt Schritt und Status`, async (t) => {
    const skalierungAntwort = (auftrag) => Response.json({}, { status: auftrag === abgelehnter ? 500 : 200 });
    istRotWegen(await laufeBisZumErgebnis(t, { skalierungAntwort }), muster);
  });
}

test("Schrumpfen: ein Anruf, der 110 s auf eine Leitung wartet, 120 s spricht und 40 s ausgewertet wird, zählt als beendet, und nur seine Wartezeit steht im Ergebnis", async (t) => {
  const faelle = { [AUSGEHEND]: { wartetAufLeitungMs: 110_000, ergebnisOffenMs: 40_000 } };
  const { schrumpfphasen } = await laufeBisZumErgebnis(t, { bereiche: [{ ab: 0, kunden: 1000 }], beimSchrumpfen: { echteKunden: { faelle } } });
  const [{ ergebnis, anrufe }] = schrumpfphasen;
  assert.deepEqual(anrufe.map(({ dauerMs }) => dauerMs), [120_000, 120_000, 120_000], "jedes Gespräch dauert 120 s");
  assert.equal(ergebnis.verloreneAnrufe, 0);
  const { ausgeloest } = anrufe[AUSGEHEND];
  assert.deepEqual(ergebnis.wartendeAnrufe, [{ von: ausgeloest, bis: ausgeloest + 110_000 }]);
});

test("Schrumpfen: es rufen nur Bestandskunden an, niemand wird angerufen, und niemand kauft neu", async (t) => {
  const kunden = [0, 1, 5, 19, 20, 39];
  const { schrumpfphasen } = await laufeBisZumErgebnis(t, { bereiche: [{ ab: 0, kunden: 1000 }], beimSchrumpfen: { echteKunden: { kunden, faelle: {} } } });
  const [{ anrufe }] = schrumpfphasen;
  assert.deepEqual(anrufe.map(({ richtung }) => richtung), kunden.map(() => "ausgehend"));
  assert.deepEqual(anrufe.filter(({ kunde }) => !/^k6-bestand-\d+@/.test(kunde)), [], "Anrufe von anderen als Bestandskunden");
});
