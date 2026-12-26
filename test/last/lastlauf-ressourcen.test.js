import assert from "node:assert/strict";
import { test } from "node:test";

import { fuehreStagingLastlaufAus, meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { laufe as laufeGrenzen } from "./grenzen-welt.js";
import { baueWelt } from "./render-neustart-welt.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const JETZT_MS = 1_800_000_000_000;
const ERSATZ = "https://ersatz-last.example.invalid";
const METRIKEN = "https://metriken.example.invalid";
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_SERVERFEHLER = 500;
const TAKT_MS = 10_000;
const HALBER_TAKT_MS = 5000;
const RUHE_RUNDEN = 20;
const PROZENT = 100;
const RUHIGE_LAST = 10;
const CPU_ANZAHL = 0.5;
const UNBEKANNTER_PFAD = "/v2/pfad-den-der-ersatz-nicht-kennt";
const ZUSAMMENFASSUNG = "zusammenfassung.md";
const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  GITHUB_SHA: COMMIT,
  STAGING_DATENBANK_URL: DATENBANK_ADRESSE,
  STAGING_METRIK_URL: METRIKEN,
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
});
const GRUEN = Object.freeze({
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  verpassteStarts: 0,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
});

const json = (wert, status = HTTP_OK) => new Response(JSON.stringify(wert), { status });
const serverfehler = () => json({}, HTTP_SERVERFEHLER);
const unbekannt = (...anzahlen) => anzahlen.map((anzahl, nummer) => ({ methode: "GET", pfad: `${UNBEKANNTER_PFAD}/${nummer}`, anzahl }));

const ruhe = async () => {
  for (let runde = 0; runde < RUHE_RUNDEN; runde += 1) await new Promise((weiter) => setImmediate(weiter));
};

function stelleRechner() {
  const kerne = [0, 1].map(() => ({ user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }));
  return {
    arbeite(ms, lastProzent) {
      const [ersterKern, zweiterKern] = kerne;
      const beschaeftigt = (2 * ms * lastProzent) / PROZENT;
      const imErsten = Math.min(ms, beschaeftigt);
      ersterKern.user += imErsten;
      ersterKern.idle += ms - imErsten;
      zweiterKern.sys += beschaeftigt - imErsten;
      zweiterKern.idle += ms - (beschaeftigt - imErsten);
    },
    lies: () => kerne.map((times) => ({ model: "erfunden", speed: 1, times: { ...times } })),
  };
}

const takte = (...lasten) => lasten.map((lastProzent) => ({ ms: TAKT_MS, lastProzent }));
const DREI_TAKTE = takte(RUHIGE_LAST, RUHIGE_LAST, RUHIGE_LAST);

function welt(t, { art = "kurz", status = () => ({}), abschnitte = DREI_TAKTE, k6 = () => GRUEN }) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const rechner = stelleRechner();
  const stand = { phase: "vorab", takt: 0, rate: undefined, k6Starts: 0 };
  const ersatz = baueErsatz({
    status: async (koerper) => {
      const antwort = stand.phase === "vorab" ? {} : await status(stand);
      return antwort instanceof Response ? antwort : json({ ...koerper, cpuAnzahl: CPU_ANZAHL, offeneAnfragen: 1, ...antwort });
    },
  });
  const wege = {
    [`${STAGING_ADRESSE}/healthz`]: () => json({ ok: true, commit: COMMIT }),
    [`${STAGING_ADRESSE}/intern/status`]: () => new Response("{}", { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } }),
    [`${METRIKEN}/api/v1/query`]: () => json({ status: "success", data: { result: [{ metric: {}, value: [0, "0"] }] } }),
    [`${STAGING_ADRESSE}/auth/login`]: () => {
      stand.phase = "anfang";
      return new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } });
    },
  };
  const abfrage = async (adresse, optionen) => {
    const { origin, pathname } = new URL(adresse);
    if (origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
    return wege[`${origin}${pathname}`]();
  };
  const fuehreAus = async (_befehl, { rate, belege }) => {
    Object.assign(stand, { phase: "anfang", takt: 0, rate, k6Starts: stand.k6Starts + 1 });
    await ruhe();
    for (const { ms, lastProzent } of abschnitte) {
      if (lastProzent !== undefined) rechner.arbeite(ms, lastProzent);
      Object.assign(stand, { phase: "takt", takt: stand.takt + 1 });
      t.mock.timers.tick(ms);
      await ruhe();
    }
    stand.phase = "ende";
    const ergebnis = k6(stand);
    return belege ? { ...ergebnis, anrufe: [] } : ergebnis;
  };
  return { umgebung: { ...UMGEBUNG, ART: art }, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, k6Befehl: ["k6"], jetztMs: () => JETZT_MS, kerne: rechner.lies };
}

function melde(lauf) {
  const dateien = {};
  const zeilen = [];
  const code = meldeLauf(lauf, { GITHUB_STEP_SUMMARY: ZUSAMMENFASSUNG, KURVE_DATEI: "kurve.json" }, {
    schreibe: (pfad, text) => (dateien[pfad] = text),
    haengeAn: (pfad, text) => (dateien[pfad] = (dateien[pfad] ?? "") + text),
    ausgabe: (text) => zeilen.push(text),
  });
  assert.equal(zeilen.length, 1, "der Lauf meldet genau eine JSON-Zeile");
  const { ergebnis, urteil } = JSON.parse(zeilen[0]);
  const kurve = dateien["kurve.json"] === undefined ? undefined : JSON.parse(dateien["kurve.json"]);
  return { code, ergebnis, urteil, kurve, zusammenfassung: dateien[ZUSAMMENFASSUNG] ?? "", ausgabe: [...zeilen, ...Object.values(dateien)].join("\n") };
}

const laufe = async (t, fall = {}) => melde(await fuehreStagingLastlaufAus(welt(t, fall)));

function teil({ ergebnis }, name) {
  assert.ok(ergebnis.ressourcen?.[name], `das Ergebnis nennt unter ressourcen den Teil ${name}, war: ${JSON.stringify(ergebnis)}`);
  return ergebnis.ressourcen[name];
}

function istNichtGemessen(wert, name) {
  assert.deepEqual(Object.keys(wert ?? {}), ["nichtGemessen"], `${name} ist nicht gemessen statt 0 oder geraten, war: ${JSON.stringify(wert)}`);
  assert.match(wert.nichtGemessen, /\S/, `${name} nennt den Grund`);
}

const zellen = (zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim());

function ressourcenTabelle(zusammenfassung) {
  const zeilen = zusammenfassung.split("\n").map((zeile) => zeile.trim());
  const kopf = zeilen.findIndex((zeile) => /^\|\s*Ressource\s*\|\s*Auslastung\s*\|\s*Stau\s*\|\s*Fehler\s*\|$/.test(zeile));
  assert.ok(kopf >= 0, `die Zusammenfassung hat eine Tabelle mit den Spalten Ressource, Auslastung, Stau und Fehler, war:\n${zusammenfassung}`);
  const danach = zeilen.slice(kopf + 2);
  const ende = danach.findIndex((zeile) => !zeile.startsWith("|"));
  const reihen = danach.slice(0, ende < 0 ? undefined : ende).map(zellen);
  for (const reihe of reihen) assert.ok(reihe.length === 4 && reihe.every((zelle) => zelle !== ""), `jede Zelle ist gefuellt, war: ${reihe.join(" | ")}`);
  const zeile = (name) => {
    const [, auslastung, stau, fehler] = reihen.find(([ressource]) => ressource.includes(name)) ?? assert.fail(`keine Zeile fuer ${name} in:\n${zusammenfassung}`);
    return { auslastung, stau, fehler };
  };
  return { ueberschrift: zeilen.slice(0, kopf).findLast((text) => text.startsWith("#")), ersatz: zeile("Ersatz-Server"), lasttreiber: zeile("Lasttreiber") };
}

const nenntZahl = (text, zahl) => assert.match(text, new RegExp(`(?<![\\d.,])${zahl}(?![\\d]|[.,]\\d)`));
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
  });
  assert.equal(lauf.ergebnis.gueltig, true);
});

for (const art of ["kurz", "last", "spitze", "dauer"]) {
  test(`Lastlauf ${art}: die Zusammenfassung zeigt fuer Ersatz-Server und Lasttreiber Auslastung, Stau und Fehler`, async (t) => {
    const status = ({ phase, takt }) => ({ cpu: phase === "takt" ? 40 + takt : 1, offeneAnfragen: 18, unbekanntePfade: unbekannt(phase === "ende" ? 29 : 0) });
    const { ergebnis, zusammenfassung } = await laufe(t, { art, status, abschnitte: takte(20, 60, 25), ...verpasst(13) });
    const { ersatz, lasttreiber } = ressourcenTabelle(zusammenfassung);
    nenntZahl(ersatz.auslastung, 43);
    nenntZahl(ersatz.stau, 17);
    nenntZahl(ersatz.fehler, 29);
    nenntZahl(lasttreiber.auslastung, 60);
    nenntZahl(`${lasttreiber.stau} ${lasttreiber.fehler}`, 13);
    assert.deepEqual(ergebnis.ressourcen.lasttreiber.verpassteStarts, { wert: 13 });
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
    teil(gemeldet, "ersatz");
    teil(gemeldet, "lasttreiber");
    assert.equal(gemeldet.ergebnis.gueltig, true);
    ressourcenTabelle(gemeldet.zusammenfassung);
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

test("Stresslauf Gueltigkeit: verpasst der Lasttreiber nur in der Ueberlast nach dem Engpass Starts, ist der ganze Lauf ungueltig und nennt diese Stufe", async (t) => {
  const { ergebnis, zusammenfassung } = await laufe(t, {
    art: "stress",
    k6: ({ rate }) => ({ ...GRUEN, fehlerquoteProzent: rate === 30 ? 0.7 : 0.1, verpassteStarts: rate === 40 ? 6 : 0 }),
  });
  assert.equal(ergebnis.gueltig, false);
  assert.match(ergebnis.grund, /Stufe 40\b/);
  assert.match(ergebnis.grund, /verpasst\D*\b6\b/i);
  assert.doesNotMatch(ergebnis.grund, /Stufe (?!40\b)\d+/, "die anderen Stufen waren in Ordnung");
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

test("Stresslauf Ressourcen: die Tabelle zeigt die Stufe mit dem Engpass und nennt sie in der Ueberschrift, nicht Ueberlast oder Erholung danach", async (t) => {
  const { zusammenfassung } = await laufe(t, {
    art: "stress",
    status: ({ rate, phase }) => ({ cpu: phase === "takt" ? rate + 1 : 1 }),
    k6: ({ rate }) => ({ ...GRUEN, fehlerquoteProzent: rate === 30 ? 0.7 : 0.1 }),
  });
  const { ueberschrift, ersatz } = ressourcenTabelle(zusammenfassung);
  assert.match(ueberschrift ?? "", /\b30\b/);
  nenntZahl(ersatz.auslastung, 31);
});
