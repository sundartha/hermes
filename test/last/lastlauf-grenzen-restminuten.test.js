import assert from "node:assert/strict";
import { test } from "node:test";

import { bewerteGrenzen } from "../../scripts/last/grenzen.mjs";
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
  WIRKSAM,
  zellen,
} from "./grenzen-welt.js";

const HTTP_KAPUTT = 500;
const KUNDEN = dreiKunden("grenze_minuten");
const [ERSTER, BETROFFENER] = KUNDEN;
const MINUTEN = /minuten/i;
const GRUEN = Object.freeze({ gruen: true, gruende: [] });
const VORGESPRAECHE = 2;
const GESPRAECHE = 4;
const PRUEF_STELLEN = [2, 3, 4, 5];
const LETZTES = 5;
const VORGESPRAECH_MS = 390_000;
const PRUEFGESPRAECH_MS = 300_000;
const TAKT_MS = 15_000;
const REST_S = 360;
const SCHRANKE_S = 132;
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

test("Lastlauf grenzen, Restminuten: jeder Kunde wird mit dem Rest und dem Verbrauch gerechnet, die er wirklich hatte", async (t) => {
  const [unbeendet, knapp, spaetGebucht] = KUNDEN;
  const lauf = await laufeMitTakt(t, {
    faelle: {
      [unbeendet]: { wacheNachMs: null },
      [knapp]: { jeAnruf: jeGespraech([0], { gespraechMs: 430_000 }) },
      [spaetGebucht]: { jeAnruf: { 1: { buchungNachMs: 20_000 } } },
    },
  });

  await t.test("beendet Hermes die Gespraeche gar nicht, wartet der Kunde ihr Ende nach 5 Minuten ab und die ganze Ueberziehung zaehlt", () => {
    assert.deepEqual(zeileVon(lauf, unbeendet), { kunde: unbeendet, rest: REST_S, verbraucht: 1200, ueberziehung: 840, schranke: SCHRANKE_S });
  });

  await t.test("mit genau 5 Minuten Rest ist die Pruefung gueltig und rechnet mit dem gelesenen Rest", () => {
    assert.deepEqual(zeileVon(lauf, knapp), { kunde: knapp, rest: 300, verbraucht: 340, ueberziehung: 40, schranke: SCHRANKE_S });
  });

  await t.test("bucht Hermes ein Vorgespraech erst 20 s nach seinem Ende, wartet der Kunde darauf, bevor er den Rest liest", () => {
    assert.equal(zeileVon(lauf, spaetGebucht).rest, REST_S);
  });

  assert.deepEqual(lauf.urteil, { gruen: false, gruende: [`minuten:${unbeendet}`] }, "rot ist nur der Kunde, dessen Gespraeche Hermes nicht beendet hat");
});

test("Lastlauf grenzen, Restminuten: nennt Staging den Fristen-Takt nicht, laesst sich keine Schranke rechnen und k6 startet nicht", async () => {
  assert.match(await abbruchVorK6(mitWerten({ FRISTEN_TAKT_MS: undefined })), /FRISTEN_TAKT_MS/);
});

const NICHT_GEPRUEFT = [
  ["eines der 4 Gespraeche nie abgehoben wird", { jeAnruf: { [LETZTES]: { ohneAnnahmezeit: true } } }],
  ["Hermes einen der ausgehenden Anrufe abweist", { versuche: { 1: { text: TEXTE.minutes } } }],
  ["eines der 4 Gespraeche erst beginnt, als die anderen schon beendet sind, obwohl die Ueberziehung unter der Schranke bleibt", { jeAnruf: { ...jeGespraech(PRUEF_STELLEN, { gespraechMs: 130_000 }), [LETZTES]: { klingelnMs: 137_000, gespraechMs: 50_000, wacheNachMs: null } } }],
];
const VORGESPRAECH_GESTOERT = [
  ["Hermes ein Vorgespraech nie bucht", { jeAnruf: { 1: { nieGebucht: true } } }],
  ["der Ersatz die eingehenden Anrufe ablehnt", { eingehendStatus: HTTP_KAPUTT }],
  ["der Ersatz die Gespraechsdauer nicht annimmt", { meldungStatus: HTTP_KAPUTT }],
];
const KUNDENWEG_GESTOERT = [
  ["der Kunde sich nicht anmelden kann", { loginStatus: HTTP_KAPUTT }],
  ["list_calls bei dem Kunden nie antwortet", { listeStoerung: "gateway" }],
  ["ein Gespraech der Pruefung nie endet", { jeAnruf: { [LETZTES]: { haengt: true } } }],
];

for (const [was, stoerungen] of [["nicht geprueft wurde", NICHT_GEPRUEFT], ["das Vorgespraech scheitert", VORGESPRAECH_GESTOERT], ["der Weg des Kunden scheitert", KUNDENWEG_GESTOERT]]) {
  test(`Lastlauf grenzen, Restminuten: der Lauf endet rot und nennt jeden Kunden, bei dem ${was}`, async (t) => {
    const lauf = await laufeMitTakt(t, { faelle: Object.fromEntries(stoerungen.map(([, fall], stelle) => [KUNDEN[stelle], fall])) });
    const gruende = gruendeDerGrenze(lauf, MINUTEN);
    for (const [stelle, [name]] of stoerungen.entries()) await t.test(name, () => pruefeKundeGenannt(gruende, KUNDEN[stelle]));
  });
}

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

test("Lastlauf grenzen, Restminuten: kennt Grafana am Ende keine Fristen-Runde und keinen Zaehler von Staging, ist der Lauf rot mit der Metrik als Grund, und die Tabelle der Kunden steht trotzdem da", async (t) => {
  const nurProduktion = [{ instance: PRODUKTION_REIHE, wert: 1 }];
  const lauf = await laufeMitTakt(t, { metrik: grafana({ runden: nurProduktion, versaeumt: nurProduktion }) });
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["fristen_metrik_fehlt"] });
  assert.deepEqual(minutenTabelle(lauf).map(({ kunde }) => kunde), KUNDEN);
});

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

const OHNE_VERSAEUMTE = Object.freeze({ wert: 0 });
const NICHT_GEMESSEN = Object.freeze({ nichtGemessen: "staging_meldet_keinen_wert" });
const RUHIGE_RUNDE = Object.freeze({ hoechst: 5 });

function belegeMit(kunde, { rest = 360, verbraucht = 460, gespraeche = 4, nacheinander = false }) {
  const dauerMs = (verbraucht * 1000) / gespraeche;
  const anrufe = Array.from({ length: gespraeche }, (_, stelle) => {
    const beginn = nacheinander ? stelle * dauerMs : 0;
    return { kunde, beginn, ende: beginn + dauerMs };
  });
  return [{ kunde, rest }, ...anrufe];
}

function bewerteRestminuten({ taktMs = TAKT_MS, runde = RUHIGE_RUNDE, versaeumteFristen = OHNE_VERSAEUMTE, ...verbrauch }) {
  const grenzBelege = KUNDEN.flatMap((kunde) => belegeMit(kunde, kunde === BETROFFENER ? verbrauch : {}));
  const { urteil, grenzBericht } = bewerteGrenzen({ ressourcen: { server: { versaeumteFristen } }, grenzBelege }, { ...WIRKSAM, FRISTEN_TAKT_MS: taktMs }, runde);
  return { gruende: urteil.gruende.filter((grund) => /^(minuten|fristen_metrik_fehlt)/.test(grund)), hergeleitet: !NICHT_HERGELEITET.test(grenzBericht) };
}

for (const { fall, eingabe, gruende } of [
  { fall: "131 s Ueberziehung bei Takt 15 s", eingabe: { verbraucht: 491 }, gruende: [] },
  { fall: "132 s Ueberziehung bei Takt 15 s", eingabe: { verbraucht: 492 }, gruende: ["minuten:grenze_minuten-1"] },
  { fall: "127 s Ueberziehung bei Takt 14 s", eingabe: { taktMs: 14_000, verbraucht: 487 }, gruende: [] },
  { fall: "128 s Ueberziehung bei Takt 14 s", eingabe: { taktMs: 14_000, verbraucht: 488 }, gruende: ["minuten:grenze_minuten-1"] },
  { fall: "300 s Rest vor der Pruefung", eingabe: { rest: 300, verbraucht: 340 }, gruende: [] },
  { fall: "299 s Rest vor der Pruefung", eingabe: { rest: 299, verbraucht: 340 }, gruende: ["minuten_vorverbrauch:grenze_minuten-1"] },
  { fall: "weniger verbraucht als der Rest", eingabe: { verbraucht: 240 }, gruende: ["minuten:grenze_minuten-1"] },
  { fall: "der Rest genau aufgebraucht", eingabe: { verbraucht: 360 }, gruende: ["minuten:grenze_minuten-1"] },
  { fall: "nur 3 Gespraeche", eingabe: { gespraeche: 3 }, gruende: ["minuten:grenze_minuten-1"] },
  { fall: "4 Gespraeche nacheinander statt zugleich", eingabe: { nacheinander: true }, gruende: ["minuten:grenze_minuten-1"] },
  { fall: "laengste Fristen-Runde nicht gemessen", eingabe: { runde: NICHT_GEMESSEN }, gruende: ["fristen_metrik_fehlt"] },
  { fall: "versaeumte Fristen nicht gemessen", eingabe: { versaeumteFristen: NICHT_GEMESSEN }, gruende: ["fristen_metrik_fehlt"] },
]) {
  test(`Lastlauf grenzen, Restminuten: ${fall} ergibt ${gruende.join() || "keinen Grund"}`, () => {
    assert.deepEqual(bewerteRestminuten(eingabe).gruende, gruende);
  });
}

for (const { taktMs, hoechst, hergeleitet } of [
  { taktMs: 15_000, hoechst: 14_999, hergeleitet: true },
  { taktMs: 15_000, hoechst: 15_000, hergeleitet: false },
  { taktMs: 14_000, hoechst: 14_500, hergeleitet: false },
]) {
  test(`Lastlauf grenzen, Restminuten: dauert die laengste Fristen-Runde ${hoechst} ms bei Takt ${taktMs} ms, ist die Schranke ${hergeleitet ? "" : "nicht "}hergeleitet und der Lauf deshalb nicht rot`, () => {
    assert.deepEqual(bewerteRestminuten({ taktMs, runde: { hoechst } }), { gruende: [], hergeleitet });
  });
}
