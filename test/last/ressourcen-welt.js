import assert from "node:assert/strict";

import { meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { fuehreMitRenderAus } from "./staging-lauf.js";
import { statusAntwort } from "./staging-soll.js";
import { COMMIT, ERSATZ, messwertAntwort, METRIK_ADRESSE, UMGEBUNG } from "./staging-zugaenge.js";

const JETZT_MS = 1_800_000_000_000;
const MS_JE_SEKUNDE = 1000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
export const TAKT_MS = 10_000;
const RUHE_RUNDEN = 20;
const PROZENT = 100;
const RUHIGE_LAST = 10;
const CPU_ANZAHL = 0.5;
const ZUSAMMENFASSUNG = "zusammenfassung.md";
export const GRUEN = Object.freeze({
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  verpassteStarts: 0,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
});

export const json = (wert, status = HTTP_OK) => new Response(JSON.stringify(wert), { status });

export const ruhe = async () => {
  for (let runde = 0; runde < RUHE_RUNDEN; runde += 1) await new Promise((weiter) => setImmediate(weiter));
};

export function stelleRechner() {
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

export const takte = (...lasten) => lasten.map((lastProzent) => ({ ms: TAKT_MS, lastProzent }));
const DREI_TAKTE = takte(RUHIGE_LAST, RUHIGE_LAST, RUHIGE_LAST);

function welt(t, { art = "kurz", status = () => ({}), abschnitte = DREI_TAKTE, k6 = () => GRUEN, metrik = () => messwertAntwort(), dauerMs = 0, oeffneDatenbank, waehrend = () => {}, beruhigt = ruhe, umgebung }) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const rechner = stelleRechner();
  const jetztMs = () => JETZT_MS + dauerMs * Math.max(0, stand.phase === "ende" ? stand.k6Starts : stand.k6Starts - 1);
  const stand = { phase: "vorab", takt: 0, rate: undefined, k6Starts: 0 };
  const ersatz = baueErsatz({
    status: async (koerper) => {
      const antwort = stand.phase === "vorab" ? {} : await status(stand);
      return antwort instanceof Response ? antwort : json({ ...koerper, cpuAnzahl: CPU_ANZAHL, offeneAnfragen: 1, ...antwort });
    },
  });
  const wege = {
    [`${STAGING_ADRESSE}/healthz`]: () => json({ ok: true, commit: COMMIT }),
    [`${STAGING_ADRESSE}/intern/status`]: () => statusAntwort({ art }),
    [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
  };
  const notiere = (schritt) => {
    if (schritt === "gezählt") stand.phase = "anfang";
  };
  const abfrage = async (adresse, optionen) => {
    const { origin, pathname, searchParams } = new URL(adresse);
    if (origin === METRIK_ADRESSE) return stand.phase === "vorab" ? messwertAntwort() : metrik(searchParams.get("query"), { jetztS: jetztMs() / MS_JE_SEKUNDE });
    if (origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
    return wege[`${origin}${pathname}`]();
  };
  const fuehreAus = async (_befehl, { rate, belege }) => {
    Object.assign(stand, { phase: "anfang", takt: 0, rate, k6Starts: stand.k6Starts + 1 });
    await beruhigt();
    for (const { ms, lastProzent } of abschnitte) {
      if (lastProzent !== undefined) rechner.arbeite(ms, lastProzent);
      Object.assign(stand, { phase: "takt", takt: stand.takt + 1 });
      await waehrend(stand);
      t.mock.timers.tick(ms);
      await beruhigt();
    }
    stand.phase = "ende";
    const ergebnis = k6(stand);
    return belege ? { ...ergebnis, anrufe: [] } : ergebnis;
  };
  return { umgebung: { ...UMGEBUNG, ART: art, ...umgebung }, abfrage, oeffneDatenbank: oeffneDatenbank ?? gestellterBestand({ notiere }), fuehreAus, k6Befehl: ["k6"], jetztMs, kerne: rechner.lies };
}

export function melde(lauf) {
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

export const laufe = async (t, fall = {}) => melde(await fuehreMitRenderAus(welt(t, fall)));

export function teil({ ergebnis }, name) {
  assert.ok(ergebnis.ressourcen?.[name], `das Ergebnis nennt unter ressourcen den Teil ${name}, war: ${JSON.stringify(ergebnis)}`);
  return ergebnis.ressourcen[name];
}

export function istNichtGemessen(wert, name) {
  assert.deepEqual(Object.keys(wert ?? {}), ["nichtGemessen"], `${name} ist nicht gemessen statt 0 oder geraten, war: ${JSON.stringify(wert)}`);
  assert.match(wert.nichtGemessen, /\S/, `${name} nennt den Grund`);
}

const zellen = (zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim());

export function ressourcenTabelle(zusammenfassung) {
  const zeilen = zusammenfassung.split("\n").map((zeile) => zeile.trim());
  const kopf = zeilen.findIndex((zeile) => /^\|\s*Ressource\s*\|\s*Auslastung\s*\|\s*Stau\s*\|\s*Fehler\s*\|$/.test(zeile));
  assert.ok(kopf >= 0, `die Zusammenfassung hat eine Tabelle mit den Spalten Ressource, Auslastung, Stau und Fehler, war:\n${zusammenfassung}`);
  const danach = zeilen.slice(kopf + 2);
  const ende = danach.findIndex((zeile) => !zeile.startsWith("|"));
  const reihen = danach.slice(0, ende < 0 ? undefined : ende).map(zellen);
  for (const reihe of reihen) assert.ok(reihe.length === 4 && reihe.every((zelle) => zelle !== ""), `jede Zelle ist gefuellt, war: ${reihe.join(" | ")}`);
  const zeile = (name) => {
    const [, auslastung, stau, fehler] = reihen.find(([ressource]) => ressource === name) ?? assert.fail(`keine Zeile fuer ${name} in:\n${zusammenfassung}`);
    return { auslastung, stau, fehler };
  };
  return { ueberschrift: zeilen.slice(0, kopf).findLast((text) => text.startsWith("#")), server: () => zeile("Server"), leitungsplaetze: () => zeile("Leitungsplätze"), datenbank: () => zeile("Datenbank"), ersatz: zeile("Ersatz-Server"), lasttreiber: zeile("Lasttreiber") };
}

export const nenntZahl = (text, zahl) => assert.match(text, new RegExp(`(?<![\\d.,])${zahl}(?![\\d]|[.,]\\d)`));
