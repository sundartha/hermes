import assert from "node:assert/strict";
import { test } from "node:test";

import { laufe as laufeGrenzen } from "./grenzen-welt.js";
import { baueWelt } from "./render-neustart-welt.js";
import { GRUEN, istNichtGemessen, json, laufe, melde, nenntZahl, ressourcenTabelle, ruhe, takte, teil } from "./ressourcen-welt.js";

const HTTP_SERVERFEHLER = 500;
const HALBER_TAKT_MS = 5000;
const UNBEKANNTER_PFAD = "/v2/pfad-den-der-ersatz-nicht-kennt";

const serverfehler = () => json({}, HTTP_SERVERFEHLER);
const unbekannt = (...anzahlen) => anzahlen.map((anzahl, nummer) => ({ methode: "GET", pfad: `${UNBEKANNTER_PFAD}/${nummer}`, anzahl }));
const verpasst = (verpassteStarts) => ({ k6: () => ({ ...GRUEN, verpassteStarts }) });
const jeTakt = (feld, werte, sonst) => ({ phase, takt }) => ({ [feld]: phase === "takt" ? werte[takt - 1] : sonst });

test("Lastlauf Ressourcen: CPU des Ersatz-Servers ist Durchschnitt und Hoechstwert der Ablesungen alle 10 s, Anfang und Ende des Laufs zaehlen nicht mit", async (t) => {
  const lauf = await laufe(t, { status: jeTakt("cpu", [10, 20, 30], 99) });
  assert.deepEqual(teil(lauf, "ersatz").cpuProzent, { durchschnitt: 20, hoechst: 30, messungen: 3 });
  assert.deepEqual([lauf.ergebnis.gueltig, lauf.ergebnis.grund], [true, undefined]);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("Lastlauf Ressourcen: nennt der Ersatz-Server im Lauf eine andere CPU-Zahl, steht die zuletzt gemeldete im Ergebnis", async (t) => {
  const lauf = await laufe(t, { status: ({ phase, takt }) => ({ cpuAnzahl: phase === "ende" || takt === 3 ? 0.5 : 2 }) });
  assert.deepEqual(teil(lauf, "ersatz").cpuAnzahl, { wert: 0.5 });
});

test("Lastlauf Ressourcen: offene Anfragen am Ersatz-Server zaehlen ohne die Status-Abfrage selbst und nur waehrend der Last", async (t) => {
  const lauf = await laufe(t, { status: jeTakt("offeneAnfragen", [1, 5, 3], 50) });
  assert.deepEqual(teil(lauf, "ersatz").offeneAnfragen, { durchschnitt: 2, hoechst: 4, messungen: 3 });
});

const UNBEKANNTE_PFADE = [
  ["7 am Anfang und 9 am Ende sind 2 im Lauf", { anfang: [3, 4], takt: [3, 4], ende: [3, 4, 2] }, { wert: 2 }],
  ["ohne neue Anfrage sind es 0", { anfang: [7], takt: [7], ende: [7] }, { wert: 0 }],
  ["startet der Ersatz-Server im Lauf neu und zaehlt danach 4, sind es 4", { anfang: [7], takt: [1], ende: [4] }, { wert: 4 }],
  ["scheitert die Ablesung am Ende, gilt die letzte waehrend der Last", { anfang: [7], takt: [6, 4], ende: undefined }, { wert: 3 }],
];

for (const [name, { anfang, takt, ende }, erwartet] of UNBEKANNTE_PFADE) {
  test(`Lastlauf Ressourcen: Anfragen an unbekannte Pfade des Ersatz-Servers, ${name}`, async (t) => {
    const anzahlen = { anfang, takt, ende };
    const lauf = await laufe(t, { status: ({ phase }) => (anzahlen[phase] === undefined ? serverfehler() : { unbekanntePfade: unbekannt(...anzahlen[phase]) }) });
    assert.deepEqual(teil(lauf, "ersatz").unbekanntePfade, erwartet);
    assert.ok(!lauf.ausgabe.includes(UNBEKANNTER_PFAD), "die Pfade kann jeder am oeffentlichen Ersatz erzeugen, sie stehen in keiner Ausgabe");
  });
}

for (const [name, lesbar] of [
  ["am Anfang", ({ phase }) => phase !== "anfang"],
  ["nach dem Anfang immer", ({ phase }) => phase === "anfang"],
]) {
  test(`Lastlauf Ressourcen: scheitert der Status des Ersatz-Servers ${name}, ist die Zahl unbekannter Pfade nicht gemessen`, async (t) => {
    const lauf = await laufe(t, { status: (stand) => (lesbar(stand) ? { unbekanntePfade: unbekannt(9) } : serverfehler()) });
    istNichtGemessen(teil(lauf, "ersatz").unbekanntePfade, "unbekanntePfade");
  });
}

test("Lastlauf Ressourcen: die Ablesung am Anfang haelt den Start der Last nicht auf", async (t) => {
  let k6StartsBeiAntwort;
  const status = async (stand) => {
    if (stand.phase === "anfang" && k6StartsBeiAntwort === undefined) {
      await ruhe();
      k6StartsBeiAntwort = stand.k6Starts;
    }
    return {};
  };
  const lauf = await laufe(t, { status });
  assert.equal(k6StartsBeiAntwort, 1, "k6 laeuft schon, waehrend die erste Antwort des Ersatzes noch aussteht");
  assert.deepEqual(teil(lauf, "ersatz").unbekanntePfade, { wert: 0 });
});

const LASTTREIBER = [
  ["90 und 50 Prozent in zwei Takten sind 70 im Durchschnitt und hoechstens 90", takte(90, 50), { durchschnitt: 70, hoechst: 90, messungen: 2 }],
  ["ein angefangener Takt zaehlt nicht", [...takte(90, 50), { ms: HALBER_TAKT_MS, lastProzent: 100 }], { durchschnitt: 70, hoechst: 90, messungen: 2 }],
  ["ein Takt ohne Bewegung der CPU-Zeiten zaehlt nicht", takte(90, undefined, 50), { durchschnitt: 70, hoechst: 90, messungen: 2 }],
];

for (const [name, abschnitte, erwartet] of LASTTREIBER) {
  test(`Lastlauf Ressourcen: CPU des Rechners, auf dem der Lasttreiber laeuft: ${name}`, async (t) => {
    const lauf = await laufe(t, { abschnitte });
    assert.deepEqual(teil(lauf, "lasttreiber").cpuProzent, erwartet);
  });
}

test("Lastlauf Ressourcen: endet der Lauf vor dem ersten vollen Takt, ist die CPU nicht gemessen und der Lauf trotz voller Last gueltig", async (t) => {
  const lauf = await laufe(t, { abschnitte: [{ ms: HALBER_TAKT_MS, lastProzent: 100 }] });
  istNichtGemessen(teil(lauf, "lasttreiber").cpuProzent, "CPU des Lasttreibers");
  istNichtGemessen(teil(lauf, "ersatz").cpuProzent, "CPU des Ersatz-Servers");
  assert.equal(lauf.ergebnis.gueltig, true);
});

test("Lastlauf Ressourcen: nennt der Lasttreiber keine Zahl verpasster Starts, ist sie nicht gemessen statt 0, und der Lauf bleibt gueltig", async (t) => {
  const lauf = await laufe(t, verpasst(undefined));
  istNichtGemessen(teil(lauf, "lasttreiber").verpassteStarts, "verpassteStarts");
  assert.equal(lauf.ergebnis.gueltig, true);
});

const cpuDesErsatzes = (hoechst) => ({ status: jeTakt("cpu", [5, hoechst, 5], 5) });
const GUELTIGKEIT = [
  ["der Ersatz-Server hoechstens 80 Prozent CPU braucht", cpuDesErsatzes(80), []],
  ["der Ersatz-Server einmal 81 Prozent CPU braucht", cpuDesErsatzes(81), [/Ersatz-Server/, /\b81\b/]],
  ["der Lasttreiber hoechstens 80 Prozent CPU braucht", { abschnitte: takte(10, 80, 10) }, []],
  ["der Lasttreiber einmal 81 Prozent CPU braucht", { abschnitte: takte(10, 81, 10) }, [/Lasttreiber/, /\b81\b/]],
  ["der Lasttreiber 3 Starts verpasst", verpasst(3), [/verpasst/i, /\b3\b/]],
  [
    "alles zugleich zutrifft",
    { ...cpuDesErsatzes(95), abschnitte: takte(10, 91, 10), ...verpasst(7) },
    [/Ersatz-Server/, /\b95\b/, /Lasttreiber/, /\b91\b/, /verpasst/i, /\b7\b/],
  ],
];

for (const [name, fall, muster] of GUELTIGKEIT) {
  const gueltig = muster.length === 0;
  test(`Lastlauf Gueltigkeit: das Ergebnis ist ${gueltig ? "gueltig" : "ungueltig und nennt jeden Grund"}, wenn ${name}, das Urteil bleibt gruen`, async (t) => {
    const { ergebnis, urteil, code, zusammenfassung } = await laufe(t, fall);
    assert.equal(ergebnis.gueltig, gueltig);
    assert.deepEqual([urteil, code], [{ gruen: true, gruende: [] }, 0]);
    if (gueltig) {
      assert.equal(ergebnis.grund, undefined);
      assert.doesNotMatch(zusammenfassung, /ungültig/i);
      return;
    }
    for (const eines of muster) assert.match(ergebnis.grund, eines);
    assert.ok(zusammenfassung.startsWith(`Ergebnis ungültig: ${ergebnis.grund}`), `das steht im ersten Satz, war:\n${zusammenfassung}`);
  });
}

test("Lastlauf Gueltigkeit: ein ungueltiger roter Lauf bleibt rot mit seinen eigenen Gruenden", async (t) => {
  const { ergebnis, urteil, code } = await laufe(t, { k6: () => ({ ...GRUEN, verpassteStarts: 3, verloreneAnrufe: 1 }) });
  assert.equal(ergebnis.gueltig, false);
  assert.deepEqual(urteil, { gruen: false, gruende: ["verlorene_anrufe"] });
  assert.equal(code, 1);
});

test("Lastlauf Ressourcen: antwortet der Ersatz-Server waehrend des Laufs nie, endet der Lauf gueltig mit seinem Urteil, und seine Werte sind in Ergebnis und Tabelle nicht gemessen", async (t) => {
  const lauf = await laufe(t, { status: () => Promise.reject(new TypeError("fetch failed")) });
  const ersatz = teil(lauf, "ersatz");
  for (const name of ["cpuProzent", "cpuAnzahl", "offeneAnfragen", "unbekanntePfade"]) istNichtGemessen(ersatz[name], name);
  assert.deepEqual([lauf.ergebnis.gueltig, lauf.urteil, lauf.code], [true, { gruen: true, gruende: [] }, 0]);
  const zeile = ressourcenTabelle(lauf.zusammenfassung).ersatz;
  for (const [zelle, { nichtGemessen }] of [
    [zeile.auslastung, ersatz.cpuProzent],
    [zeile.stau, ersatz.offeneAnfragen],
    [zeile.fehler, ersatz.unbekanntePfade],
  ]) {
    assert.ok(zelle.includes(`nicht gemessen (${nichtGemessen})`), `die Zelle nennt den Grund, war: ${zelle}`);
  }
});

test("Lastlauf Ressourcen: ein Ersatz-Server ohne Angabe seiner CPU-Zahl meldet zu niedrige CPU-Werte, sie gelten als nicht gemessen, die uebrigen Werte bleiben", async (t) => {
  const status = ({ phase }) => ({ cpu: 95, cpuAnzahl: undefined, offeneAnfragen: 3, unbekanntePfade: unbekannt(phase === "ende" ? 9 : 7) });
  const lauf = await laufe(t, { status });
  const veraltet = { nichtGemessen: "ersatz_veraltet" };
  assert.deepEqual(teil(lauf, "ersatz"), {
    cpuProzent: veraltet,
    cpuAnzahl: veraltet,
    offeneAnfragen: { durchschnitt: 2, hoechst: 2, messungen: 3 },
    unbekanntePfade: { wert: 2 },
    takteOhneAntwort: { wert: 0 },
  });
  assert.equal(lauf.ergebnis.gueltig, true);
});

for (const art of ["kurz", "last", "spitze", "dauer"]) {
  test(`Lastlauf ${art}: die Zusammenfassung zeigt fuer Datenbank, Ersatz-Server und Lasttreiber Auslastung, Stau und Fehler`, async (t) => {
    const status = ({ phase, takt }) => ({ cpu: phase === "takt" ? 40 + takt : 1, offeneAnfragen: 18, unbekanntePfade: unbekannt(phase === "ende" ? 29 : 0) });
    const { ergebnis, zusammenfassung } = await laufe(t, { art, status, abschnitte: takte(20, 60, 25), ...verpasst(13) });
    const { datenbank, ersatz, lasttreiber } = ressourcenTabelle(zusammenfassung);
    nenntZahl(ersatz.auslastung, 43);
    nenntZahl(ersatz.stau, 17);
    nenntZahl(ersatz.fehler, 29);
    nenntZahl(lasttreiber.auslastung, 60);
    nenntZahl(`${lasttreiber.stau} ${lasttreiber.fehler}`, 13);
    assert.deepEqual(ergebnis.ressourcen.lasttreiber.verpassteStarts, { wert: 13 });
    datenbank();
  });
}

const EIGENE_BERICHTE = [
  ["ausfall", (t) => baueWelt(t).laufe(), /^Q9 /m],
  ["grenzen", (t) => laufeGrenzen(t), /^## Grenzen je Kunde/m],
];

for (const [art, starte, eigenerBericht] of EIGENE_BERICHTE) {
  test(`Lastlauf ${art}: Ergebnis und Zusammenfassung nennen die Ressourcen, und ein ungueltiger Lauf sagt das vor dem Bericht dieser Art`, async (t) => {
    const lauf = await starte(t);
    const gemeldet = melde(lauf);
    teil(gemeldet, "datenbank");
    teil(gemeldet, "ersatz");
    teil(gemeldet, "lasttreiber");
    assert.equal(gemeldet.ergebnis.gueltig, true);
    ressourcenTabelle(gemeldet.zusammenfassung).datenbank();
    assert.match(gemeldet.zusammenfassung, eigenerBericht);
    const ungueltig = melde({ ...lauf, ergebnis: { ...lauf.ergebnis, gueltig: false, grund: "erfundener Grund" } });
    assert.ok(ungueltig.zusammenfassung.startsWith("Ergebnis ungültig: erfundener Grund"), ungueltig.zusammenfassung);
    assert.match(ungueltig.zusammenfassung, eigenerBericht);
  });
}

test("Stresslauf Gueltigkeit: ist nur in Stufe 40 der Ersatz-Server zu stark ausgelastet, ist der ganze Lauf ungueltig, nennt Stufe 40 zuerst und behaelt sein Urteil", async (t) => {
  const lauf = await laufe(t, { art: "stress", status: ({ rate, phase }) => ({ cpu: rate === 40 && phase === "takt" ? 81 : 7 }) });
  assert.equal(lauf.ergebnis.gueltig, false);
  assert.match(lauf.ergebnis.grund, /Stufe 40\b/);
  assert.match(lauf.ergebnis.grund, /Ersatz-Server/);
  assert.doesNotMatch(lauf.ergebnis.grund, /Stufe (?!40\b)\d+/, "die anderen Stufen waren in Ordnung");
  assert.ok(lauf.zusammenfassung.startsWith(`Ergebnis ungültig: ${lauf.ergebnis.grund}`), `das steht vor der Kapazitaetskurve, war:\n${lauf.zusammenfassung}`);
  assert.match(lauf.zusammenfassung, /^## Kapazitätskurve$/m);
  assert.deepEqual([lauf.urteil, lauf.code], [{ gruen: true, gruende: [] }, 0]);
  assert.equal(teil(lauf, "ersatz").cpuProzent.hoechst, 7, "die Ressourcen im Ergebnis bleiben die der ersten Stufe");
});

const UEBERLAST_NACH_30 = 5;

test("Stresslauf Gueltigkeit: verpasst der Lasttreiber nur in der Ueberlast nach dem Versagen Starts, ist der ganze Lauf ungueltig und nennt diese Stufe", async (t) => {
  const { ergebnis, zusammenfassung } = await laufe(t, {
    art: "stress",
    k6: ({ rate, k6Starts }) => ({ ...GRUEN, fehlerquoteProzent: rate === 30 ? 0.7 : 0.1, verpassteStarts: k6Starts === UEBERLAST_NACH_30 ? 6 : 0 }),
  });
  assert.equal(ergebnis.gueltig, false);
  assert.match(ergebnis.grund, /Stufe 30 \(Überlast\)/);
  assert.match(ergebnis.grund, /verpasst\D*\b6\b/i);
  assert.doesNotMatch(ergebnis.grund, /Stufe (?!30 \(Überlast\))\d+/, "die anderen Stufen waren in Ordnung");
  assert.ok(zusammenfassung.startsWith(`Ergebnis ungültig: ${ergebnis.grund}`), zusammenfassung);
});

test("Stresslauf Ressourcen: jeder Kurvenpunkt zaehlt nur die unbekannten Pfade seiner eigenen Stufe", async (t) => {
  let gesamt = 7;
  const lauf = await laufe(t, {
    art: "stress",
    status: () => ({ unbekanntePfade: unbekannt(gesamt) }),
    k6: ({ rate }) => {
      gesamt += rate;
      return GRUEN;
    },
  });
  const jeStufe = lauf.kurve.map(({ anrufeJeMinute, ressourcen }) => [anrufeJeMinute, ressourcen?.ersatz.unbekanntePfade]);
  assert.deepEqual(jeStufe, lauf.kurve.map(({ anrufeJeMinute }) => [anrufeJeMinute, { wert: anrufeJeMinute }]));
  assert.deepEqual(lauf.ergebnis.ressourcen, lauf.kurve[0].ressourcen);
  assert.equal(lauf.ergebnis.gueltig, true);
});

const GEZEIGTE_STUFE = [
  ["bei 30 die Fehlerquote reisst", ({ rate }) => ({ ...GRUEN, fehlerquoteProzent: rate === 30 ? 0.7 : 0.1 }), 30, 24],
  ["Hermes ab 20 zu langsam ist und bei 40 Anrufe verliert", ({ rate }) => ({ ...GRUEN, wartezeitSekunden: rate >= 20 ? 121 : 3, verloreneAnrufe: rate === 40 ? 1 : 0 }), 20, 23],
  ["keine Grenze reisst", () => GRUEN, 100, 31],
];

for (const [name, k6, stufe, cpuDerStufe] of GEZEIGTE_STUFE) {
  test(`Stresslauf Ressourcen: wenn ${name}, zeigt die Tabelle Stufe ${stufe} und nennt sie in der Ueberschrift, nicht Ueberlast oder Erholung danach`, async (t) => {
    const { zusammenfassung } = await laufe(t, { art: "stress", status: ({ k6Starts, phase }) => ({ cpu: phase === "takt" ? 20 + k6Starts : 1 }), k6 });
    const { ueberschrift, ersatz } = ressourcenTabelle(zusammenfassung);
    assert.match(ueberschrift ?? "", new RegExp(`\\b${stufe}\\b`));
    nenntZahl(ersatz.auslastung, cpuDerStufe);
  });
}
