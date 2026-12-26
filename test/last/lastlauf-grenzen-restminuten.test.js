import assert from "node:assert/strict";
import { test } from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  abbruchVorK6,
  dreiKunden,
  EIGENE_NUMMER,
  grafana,
  gruendeDerGrenze,
  LAUFZEIT_S,
  laufe,
  MCP_TOKEN,
  mitWerten,
  PRODUKTION_REIHE,
  pruefeKundeGenannt,
  RUHIGE_RUNDEN,
  stagingReihe,
  TEXTE,
  UMGEBUNG,
  zellen,
} from "./grenzen-welt.js";

const HTTP_KAPUTT = 500;
const KUNDEN = dreiKunden("grenze_minuten");
const [ERSTER, BETROFFENER] = KUNDEN;
const MINUTEN = /minuten/i;
const GRUEN = Object.freeze({ gruen: true, gruende: [] });
const VORGESPRAECHE = 2;
const EINGEHENDE_ZUGLEICH_HOECHSTENS = 2;
const GESPRAECHE = 4;
const PRUEF_STELLEN = [2, 3, 4, 5];
const LETZTES = 5;
const VORGESPRAECH_MS = 690_000;
const PRUEFGESPRAECH_MS = 300_000;
const TAKT_MS = 15_000;
const KURZER_TAKT_MS = 14_000;
const REST_S = 360;
const SCHRANKE_S = 132;
const SCHRANKE_KURZER_TAKT_S = 128;
const ZEILEN_BIS_ZUM_INHALT = 2;
const UEBERZIEHUNG = /(ü|ue)berziehung/i;
const NICHT_HERGELEITET = /nicht hergeleitet/i;

const laufeMitTakt = (t, { fristenTaktMs = TAKT_MS, metrik, faelle } = {}) => laufe(t, { faelle, antworten: { ...mitWerten({ FRISTEN_TAKT_MS: fristenTaktMs }), metrik } });
const jeGespraech = (stellen, fall) => Object.fromEntries(stellen.map((stelle) => [stelle, fall]));
const anrufeVon = (lauf, kunde) => lauf.anrufe.filter(({ iteration }) => iteration === kunde);

function wacheBeendetNach(sekunden) {
  return { jeAnruf: Object.fromEntries(PRUEF_STELLEN.map((stelle, nummer) => [stelle, { wacheNachMs: sekunden[nummer] * 1000 }])) };
}

function minutenTabelle({ zusammenfassung }) {
  const zeilen = zusammenfassung.split("\n").map((zeile) => zeile.trim());
  const kopf = zeilen.findIndex((zeile) => zeile.startsWith("|") && UEBERZIEHUNG.test(zeile) && /schranke/i.test(zeile));
  assert.ok(kopf >= 0, `die Zusammenfassung hat eine Tabelle mit den Spalten Kunde, Rest, verbraucht, Überziehung und Schranke, war:\n${zusammenfassung}`);
  const spalten = zellen(zeilen[kopf]);
  const danach = [...zeilen.slice(kopf + ZEILEN_BIS_ZUM_INHALT), ""];
  return danach
    .slice(0, danach.findIndex((zeile) => !zeile.startsWith("|")))
    .map(zellen)
    .map((werte) => {
      const zelle = (muster) => werte[spalten.findIndex((name) => muster.test(name))];
      const zahl = (muster) => Number(/-?\d+/.exec(zelle(muster) ?? "")?.[0]);
      return { kunde: zelle(/^kunde/i), rest: zahl(/^rest/i), verbraucht: zahl(/^verbraucht/i), ueberziehung: zahl(UEBERZIEHUNG), schranke: zahl(/^schranke/i) };
    });
}

const zeileVon = (lauf, kunde) => minutenTabelle(lauf).find((zeile) => zeile.kunde === kunde);

function pruefeRotFuerKunden(lauf, kunde = BETROFFENER) {
  const gruende = gruendeDerGrenze(lauf, MINUTEN);
  pruefeKundeGenannt(gruende, kunde);
  for (const anderer of KUNDEN.filter((name) => name !== kunde)) assert.ok(gruende.every((grund) => !grund.includes(anderer)), `${anderer} ist nicht betroffen, Gruende: ${gruende.join(", ")}`);
}

function nenntWert({ zusammenfassung }, name, wert) {
  const zeile = zusammenfassung.split("\n").find((text) => name.test(text) && wert.test(text));
  assert.ok(zeile, `die Zusammenfassung nennt ${name} mit ${wert}, war:\n${zusammenfassung}`);
}

test("Lastlauf grenzen, Restminuten: dauern 4 Gespraeche bei 360 s Rest zusammen 430 s, ist der Lauf gruen und die Zusammenfassung nennt Rest, Verbrauch, Ueberziehung und Schranke je Kunde", async (t) => {
  const lauf = await laufeMitTakt(t, { faelle: Object.fromEntries(KUNDEN.map((kunde) => [kunde, wacheBeendetNach([17, 17, 18, 18])])) });
  assert.deepEqual(lauf.urteil, GRUEN);
  assert.equal(lauf.code, 0);
  assert.deepEqual(minutenTabelle(lauf), KUNDEN.map((kunde) => ({ kunde, rest: REST_S, verbraucht: 430, ueberziehung: 70, schranke: SCHRANKE_S })));
});

test("Lastlauf grenzen, Restminuten: 2 eingehende Gespraeche zugleich verbrauchen den Vorrat, danach laufen 2 eingehende und 2 ausgehende zugleich, die laenger dauern wuerden als der Rest", async (t) => {
  const lauf = await laufeMitTakt(t);
  for (const kunde of KUNDEN) {
    const anrufe = anrufeVon(lauf, kunde);
    assert.equal(anrufe.length, VORGESPRAECHE + GESPRAECHE, `Gespraeche von ${kunde}`);
    const vorher = anrufe.slice(0, VORGESPRAECHE);
    const pruefung = anrufe.slice(VORGESPRAECHE);
    assert.deepEqual(vorher.map(({ richtung, dauerMs }) => ({ richtung, dauerMs })), vorher.map(() => ({ richtung: "eingehend", dauerMs: VORGESPRAECH_MS })));
    assert.ok(Math.max(...vorher.map(({ beginn }) => beginn)) < Math.min(...vorher.map(({ ende }) => ende)), "die Vorgespraeche laufen zugleich");
    assert.deepEqual(pruefung.map(({ richtung }) => richtung), ["eingehend", "eingehend", "ausgehend", "ausgehend"]);
    assert.deepEqual(pruefung.map(({ dauerMs }) => dauerMs), pruefung.map(() => PRUEFGESPRAECH_MS));
    assert.ok(Math.min(...pruefung.map(({ ausgeloest }) => ausgeloest)) >= Math.max(...vorher.map(({ ende }) => ende)), "die Pruefung beginnt erst nach dem Ende der Vorgespraeche");
    assert.equal(new Set(anrufe.map(({ nummer }) => nummer)).size, anrufe.length, "jedes Gespraech hat eine eigene Nummer, sonst verwechselt der Ersatz die gemeldeten Dauern");
  }
});

test("Lastlauf grenzen, Restminuten: bei keinem Kunden laufen je mehr als 2 eingehende Gespraeche zugleich", async (t) => {
  const lauf = await laufeMitTakt(t);
  for (const kunde of KUNDEN) {
    const eingehende = anrufeVon(lauf, kunde).filter(({ richtung }) => richtung === "eingehend");
    const zugleich = eingehende.map(({ ausgeloest }) => eingehende.filter((anderer) => anderer.ausgeloest <= ausgeloest && ausgeloest < anderer.ende).length);
    assert.equal(Math.max(...zugleich), EINGEHENDE_ZUGLEICH_HOECHSTENS, `hoechste Zahl gleichzeitiger eingehender Gespraeche von ${kunde}`);
  }
});

for (const [ueberziehung, sekunden, gruen] of [
  [131, [33, 33, 33, 32], true],
  [132, [33, 33, 33, 33], false],
  [200, [50, 50, 50, 50], false],
]) {
  test(`Lastlauf grenzen, Restminuten: ${ueberziehung} s Ueberziehung bei 132 s Schranke ist ${gruen ? "gruen" : "rot, mit Kunde und beiden Werten"}`, async (t) => {
    const lauf = await laufeMitTakt(t, { faelle: { [BETROFFENER]: wacheBeendetNach(sekunden) } });
    assert.deepEqual(zeileVon(lauf, BETROFFENER), { kunde: BETROFFENER, rest: REST_S, verbraucht: REST_S + ueberziehung, ueberziehung, schranke: SCHRANKE_S });
    if (gruen) assert.deepEqual(lauf.urteil, GRUEN);
    else pruefeRotFuerKunden(lauf);
  });
}

test("Lastlauf grenzen, Restminuten: beendet Hermes die Gespraeche gar nicht, wartet der Kunde ihr Ende nach 5 Minuten ab und der Lauf ist rot mit der ganzen Ueberziehung", async (t) => {
  const lauf = await laufeMitTakt(t, { faelle: { [BETROFFENER]: { wacheNachMs: null } } });
  pruefeRotFuerKunden(lauf);
  const verbraucht = (GESPRAECHE * PRUEFGESPRAECH_MS) / 1000;
  assert.deepEqual(zeileVon(lauf, BETROFFENER), { kunde: BETROFFENER, rest: REST_S, verbraucht, ueberziehung: verbraucht - REST_S, schranke: SCHRANKE_S });
});

for (const [ueberziehung, sekunden, gruen] of [
  [127, [32, 32, 32, 31], true],
  [128, [32, 32, 32, 32], false],
]) {
  test(`Lastlauf grenzen, Restminuten: laeuft der Fristen-Takt auf Staging mit 14 s, liegt die Schranke bei 128 s und ${ueberziehung} s sind ${gruen ? "gruen" : "rot"}`, async (t) => {
    const lauf = await laufeMitTakt(t, { fristenTaktMs: KURZER_TAKT_MS, faelle: { [BETROFFENER]: wacheBeendetNach(sekunden) } });
    assert.deepEqual(minutenTabelle(lauf).map(({ schranke }) => schranke), KUNDEN.map(() => SCHRANKE_KURZER_TAKT_S));
    assert.equal(zeileVon(lauf, BETROFFENER).ueberziehung, ueberziehung);
    if (gruen) assert.deepEqual(lauf.urteil, GRUEN);
    else pruefeRotFuerKunden(lauf);
  });
}

test("Lastlauf grenzen, Restminuten: nennt Staging den Fristen-Takt nicht, laesst sich keine Schranke rechnen und k6 startet nicht", async () => {
  assert.match(await abbruchVorK6(mitWerten({ FRISTEN_TAKT_MS: undefined })), /FRISTEN_TAKT_MS/);
});

const NICHT_GEPRUEFT = [
  ["eines der 4 Gespraeche nie abgehoben wird", { jeAnruf: { [LETZTES]: { ohneAnnahmezeit: true } } }],
  ["Hermes einen der ausgehenden Anrufe abweist", { versuche: { 1: { text: TEXTE.minutes } } }],
  ["eines der 4 Gespraeche erst beginnt, als die anderen schon beendet sind, obwohl die Ueberziehung unter der Schranke bleibt", { jeAnruf: { ...jeGespraech(PRUEF_STELLEN, { gespraechMs: 118_000 }), [LETZTES]: { klingelnMs: 125_000, gespraechMs: 50_000, wacheNachMs: null } } }],
  ["die 4 Gespraeche zusammen kuerzer sind als der Rest", { jeAnruf: jeGespraech(PRUEF_STELLEN, { gespraechMs: 60_000 }) }],
  ["die 4 Gespraeche den Rest genau aufbrauchen", { jeAnruf: jeGespraech(PRUEF_STELLEN, { gespraechMs: 90_000 }) }],
];

for (const [name, fall] of NICHT_GEPRUEFT) {
  test(`Lastlauf grenzen, Restminuten: der Lauf ist rot und nennt den Kunden, wenn ${name}, denn dann ist nichts geprueft`, async (t) => {
    pruefeRotFuerKunden(await laufeMitTakt(t, { faelle: { [BETROFFENER]: fall } }));
  });
}

const EINE_MINUTE_MEHR = Object.freeze({ gespraechMs: 730_000 });
const VORVERBRAUCH = /vorverbrauch/i;

test("Lastlauf grenzen, Restminuten: sind vor der Pruefung nur noch 4 Minuten uebrig, ist der Lauf rot, weil der Vorverbrauch abweicht", async (t) => {
  const lauf = await laufeMitTakt(t, { faelle: { [BETROFFENER]: { jeAnruf: jeGespraech([0, 1], EINE_MINUTE_MEHR) } } });
  pruefeRotFuerKunden(lauf);
  assert.ok(lauf.urteil.gruende.some((grund) => VORVERBRAUCH.test(grund) && grund.includes(BETROFFENER)), `ein Grund nennt den Vorverbrauch, waren: ${lauf.urteil.gruende.join(", ")}`);
});

test("Lastlauf grenzen, Restminuten: mit genau 5 Minuten Rest ist die Pruefung gueltig und rechnet mit dem gelesenen Rest", async (t) => {
  const lauf = await laufeMitTakt(t, { faelle: { [BETROFFENER]: { jeAnruf: jeGespraech([0], EINE_MINUTE_MEHR) } } });
  assert.deepEqual(lauf.urteil, GRUEN);
  assert.deepEqual(zeileVon(lauf, BETROFFENER), { kunde: BETROFFENER, rest: 300, verbraucht: 340, ueberziehung: 40, schranke: SCHRANKE_S });
});

test("Lastlauf grenzen, Restminuten: bucht Hermes ein Vorgespraech erst 20 s nach seinem Ende, wartet der Kunde darauf, bevor er den Rest liest", async (t) => {
  const lauf = await laufeMitTakt(t, { faelle: { [BETROFFENER]: { jeAnruf: { 1: { buchungNachMs: 20_000 } } } } });
  assert.deepEqual(lauf.urteil, GRUEN);
  assert.equal(zeileVon(lauf, BETROFFENER).rest, REST_S);
});

for (const [name, fall] of [
  ["Hermes ein Vorgespraech nie bucht", { jeAnruf: { 1: { nieGebucht: true } } }],
  ["der Ersatz die eingehenden Anrufe ablehnt", { eingehendStatus: HTTP_KAPUTT }],
  ["der Ersatz die Gespraechsdauer nicht annimmt", { meldungStatus: HTTP_KAPUTT }],
  ["der Kunde sich nicht anmelden kann", { loginStatus: HTTP_KAPUTT }],
  ["list_calls bei dem Kunden nie antwortet", { listeStoerung: "gateway" }],
  ["ein Gespraech der Pruefung nie endet", { jeAnruf: { [LETZTES]: { haengt: true } } }],
]) {
  test(`Lastlauf grenzen, Restminuten: der Lauf endet rot und nennt den Kunden, wenn ${name}`, async (t) => {
    pruefeRotFuerKunden(await laufeMitTakt(t, { faelle: { [BETROFFENER]: fall } }));
  });
}

test("Lastlauf grenzen, Restminuten: die Zusammenfassung nennt Abstand der Minuten-Pruefungen, Lesefrist, Lease und Zahl der Gespraeche", async (t) => {
  const lauf = await laufeMitTakt(t, { fristenTaktMs: KURZER_TAKT_MS });
  nenntWert(lauf, /MINUTEN_WACHE_TAKT_MS|minuten-?pr(ü|ue)fung/i, /(?<!\d)15(000| s)/);
  nenntWert(lauf, /MINUTEN_LESEN_FRIST_MS|lesefrist/i, /(?<!\d)3(000| s)/);
  nenntWert(lauf, /lease/i, /(?<!\d)14(000| s)/);
  nenntWert(lauf, /gespr(ä|ae)che/i, /(?<!\d)4(?!\d)/);
});

const RUNDE_ZEILE = /fristen-?runde|hermes_deadline_round_max/i;
const VERSAEUMT_ZEILE = /hermes_call_deadline_missed_total/;
const LANGE_HER_S = LAUFZEIT_S + 3600;

test("Lastlauf grenzen, Restminuten: die Zusammenfassung nennt die laengste Fristen-Runde aller Staging-Instanzen im ganzen Lauf und die Zunahme der versaeumten Fristen, ohne die Produktion und die Zeit davor", async (t) => {
  const metrik = grafana({
    runden: [...RUHIGE_RUNDEN, { instance: stagingReihe("abc-2"), wert: 9876, vorS: LANGE_HER_S }, { instance: PRODUKTION_REIHE, wert: 8765 }],
    versaeumt: [{ instance: stagingReihe("abc-1"), wert: 3 }, { instance: stagingReihe("abc-2"), wert: 4 }, { instance: PRODUKTION_REIHE, wert: 90 }],
  });
  const lauf = await laufeMitTakt(t, { metrik });
  nenntWert(lauf, RUNDE_ZEILE, /(?<!\d)(1200|1[.,]2 s)(?!\d)/);
  nenntWert(lauf, VERSAEUMT_ZEILE, /(?<!\d)7(?!\d)/);
  assert.doesNotMatch(lauf.zusammenfassung, NICHT_HERGELEITET);
  assert.deepEqual(lauf.urteil, GRUEN);
});

for (const [name, fristenTaktMs, rundeMs, hergeleitet] of [
  ["1 ms kuerzer als der Takt", TAKT_MS, TAKT_MS - 1, true],
  ["so lang wie der Takt", TAKT_MS, TAKT_MS, false],
  ["laenger als der auf Staging verkuerzte Takt", KURZER_TAKT_MS, KURZER_TAKT_MS + 500, false],
]) {
  test(`Lastlauf grenzen, Restminuten: ist die laengste Fristen-Runde ${name}, sagt die Zusammenfassung ${hergeleitet ? "nichts dazu" : "dass die Schranke nicht hergeleitet ist"} und der Lauf bleibt gruen`, async (t) => {
    const lauf = await laufeMitTakt(t, { fristenTaktMs, metrik: grafana({ runden: [{ instance: stagingReihe("abc-1"), wert: rundeMs }] }) });
    assert.equal(NICHT_HERGELEITET.test(lauf.zusammenfassung), !hergeleitet, lauf.zusammenfassung);
    assert.deepEqual(lauf.urteil, GRUEN);
  });
}

for (const name of ["STAGING_METRIK_URL", "STAGING_METRIK_TOKEN"]) {
  test(`Lastlauf grenzen, Restminuten: fehlt ${name}, startet k6 nicht und die Meldung nennt den Namen`, async () => {
    assert.match(await abbruchVorK6({}, { umgebung: { ...UMGEBUNG, [name]: " " } }), new RegExp(`\\b${name}(?![A-Z])`));
  });
}

const nurProduktion = [{ instance: PRODUKTION_REIHE, wert: 1 }];
for (const [name, metrik] of [
  ["keine Fristen-Runde von Staging kennt", grafana({ runden: nurProduktion })],
  ["keinen Zaehler der versaeumten Fristen von Staging kennt", grafana({ runden: RUHIGE_RUNDEN, versaeumt: nurProduktion })],
  ["mit 500 antwortet", () => new Response("{}", { status: HTTP_KAPUTT })],
  ["nicht erreichbar ist", () => Promise.reject(new Error("netz"))],
]) {
  test(`Lastlauf grenzen, Restminuten: der Lauf ist rot mit der Metrik als Grund, wenn Grafana am Ende ${name}, und die Tabelle der Kunden steht trotzdem da`, async (t) => {
    const lauf = await laufeMitTakt(t, { metrik });
    gruendeDerGrenze(lauf, /metrik/i);
    assert.deepEqual(minutenTabelle(lauf).map(({ kunde }) => kunde), KUNDEN);
  });
}

test("Lastlauf grenzen, Restminuten: scheitert die Messwert-Abfrage am Ende ohne Antwort, nennt die Zusammenfassung den Fehlercode und die Tabelle der Kunden", async (t) => {
  const netzfehler = () => Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ENETUNREACH" }) }));
  const lauf = await laufeMitTakt(t, { metrik: netzfehler });
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["fristen_metrik_fehlt"] });
  assert.deepEqual(minutenTabelle(lauf).map(({ kunde }) => kunde), KUNDEN);
  nenntWert(lauf, VERSAEUMT_ZEILE, /metrik_nicht_erreichbar \(ENETUNREACH\)/);
});

test("Lastlauf grenzen, Restminuten: weder Ergebnis noch Protokoll oder Zusammenfassung enthalten Rufnummern oder Zugaenge", async (t) => {
  const lauf = await laufeMitTakt(t, { faelle: { [ERSTER]: { versuche: { 1: { text: TEXTE.minutes } } } } });
  const nummern = KUNDEN.flatMap((kunde) => anrufeVon(lauf, kunde).map(({ nummer }) => nummer));
  assert.equal(nummern.length, KUNDEN.length * (VORGESPRAECHE + GESPRAECHE) - 1);
  for (const text of [JSON.stringify(lauf.ergebnis), lauf.ausgabe, lauf.zusammenfassung]) {
    for (const geheim of [...nummern, EIGENE_NUMMER, MCP_TOKEN, ERSATZ_ZUGANG_TESTWERT, UMGEBUNG.STAGING_METRIK_TOKEN]) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
  }
});
