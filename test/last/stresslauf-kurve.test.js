import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import { meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { fuehreMitRenderAus } from "./staging-lauf.js";
import { statusAntwort } from "./staging-soll.js";
import { COMMIT, ERSATZ, messwertAntwort, UMGEBUNG as ZUGAENGE } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const JETZT_MS = 1_800_000_000_000;
const STUFEN_JE_MINUTE = Object.freeze([5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
const GEFAHRENE_STUFEN = Object.freeze([...STUFEN_JE_MINUTE, 100, 5]);
const KURVEN_METRIKEN = Object.freeze(["hermes_eventloop_delay_p99_milliseconds", "hermes_db_pool_waiting", "hermes_queue_oldest_age_seconds"]);
const MESSTAKT_S = 60;
const MS_JE_SEKUNDE = 1000;
const STUFE_LAST_S = 180;
const STUFE_MIT_AUSLAUF_S = 540;
const VORAB_CPU_PROZENT = 99;
const CPU_ANZAHL = 0.5;
const CPU_TAKT_MS = 10_000;
const K6_TAKTE = 3;
const RUHE_RUNDEN = 20;
const CPU_JE_ANRUF_JE_MINUTE = 2;
const UMGEBUNG = Object.freeze({ ...ZUGAENGE, ART: "stress" });

globalThis.__k6 = { antwort: null, zaehler: [], exec: { scenario: { name: "kunde", iterationInTest: 0 }, vu: { idInTest: 1, iterationInScenario: 0 } } };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
register("./k6-module-attrappe.mjs", import.meta.url);
const STRESS_TREIBER = Object.freeze({
  5: () => import("../../scripts/last/ablaeufe.js?art=stress&rate=5"),
  40: () => import("../../scripts/last/ablaeufe.js?art=stress&rate=40"),
});

async function stufenProfil(rate) {
  globalThis.open = () =>
    JSON.stringify({ art: "stress", rate, kundenweg: true, ziele: [STAGING_ADRESSE], ersatz: ERSATZ, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: `${JETZT_MS}-${rate}` });
  const { options } = await STRESS_TREIBER[rate]();
  assert.deepEqual(
    Object.keys(options.scenarios ?? {}).sort(),
    ["kunde", "web", "web_erster"],
    "der Staging-Treiber hat in jeder Stufe die Szenarien kunde, web und web_erster",
  );
  const { executor, rate: kundenJeEinheit, timeUnit, duration, preAllocatedVUs, maxVUs } = options.scenarios.kunde;
  return { executor, kundenJeEinheit, timeUnit, duration, preAllocatedVUs, maxVUs };
}

const STUFEN_PROFILE = [
  [5, { executor: "constant-arrival-rate", kundenJeEinheit: 5, timeUnit: "1m", duration: "3m", preAllocatedVUs: 10, maxVUs: 40 }],
  [40, { executor: "constant-arrival-rate", kundenJeEinheit: 40, timeUnit: "1m", duration: "3m", preAllocatedVUs: 80, maxVUs: 320 }],
];

for (const [rate, erwartet] of STUFEN_PROFILE) {
  test(`A5 Profil: stress haelt die Stufe ${rate} als Anrufe je Minute mit constant-arrival-rate 3 Minuten lang`, async () => {
    assert.deepEqual(await stufenProfil(rate), erwartet);
  });
}

async function laufeOhneAbbruch(optionen) {
  try {
    return await fuehreMitRenderAus(optionen);
  } catch (fehler) {
    return assert.fail(`der Stresslauf mit Ersatz-Werten startet k6, brach aber ab: ${fehler.message}`);
  }
}

const ruhe = async () => {
  for (let runde = 0; runde < RUHE_RUNDEN; runde += 1) await new Promise((weiter) => setImmediate(weiter));
};

const ERHOLT = Object.freeze({ erholt: true, gruende: [], anrufeOhneEndstatus: 0 });
const RUHENDER_RECHNER = () => [{ model: "erfunden", speed: 1, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }];
const RUHIG = Object.freeze({ eventloop: 20, pool: 0, alter: 1 });
const ANSTIEG = "anstieg";
const UEBERLAST = "ueberlast";
const ERHOLUNG = "erholung";
const stufenart = (k6) => (k6.at(-1).belege ? UEBERLAST : k6.at(-2)?.belege ? ERHOLUNG : ANSTIEG);
const istHoechstwert = (frage) => frage.startsWith("max_over_time(");

function messwert(frage, { eventloop, pool, alter, poolAmEnde = pool, alterAmEnde = alter }) {
  if (frage.includes("eventloop")) return eventloop;
  if (frage.includes("pool")) return istHoechstwert(frage) ? pool : poolAmEnde;
  if (frage.includes("queue_oldest_age")) return istHoechstwert(frage) ? alter : alterAmEnde;
  return null;
}

function aufbau({ ergebnisJeStufe = () => ergebnis(), metrik = () => RUHIG, k6DauerS = 0, t, cpuJeStufe = () => VORAB_CPU_PROZENT }) {
  t?.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const stand = { urls: [], k6: [], vorabFragen: [], metrikUrls: [], imK6: false };
  const uhr = { ms: JETZT_MS };
  const ersatz = baueErsatz({
    cpu: () => (stand.imK6 ? cpuJeStufe(stand.k6.at(-1).rate) : VORAB_CPU_PROZENT),
    status: (koerper) => new Response(JSON.stringify({ ...koerper, cpuAnzahl: CPU_ANZAHL }), { status: HTTP_OK }),
  });
  const abfrage = async (url, optionen) => {
    const adresse = new URL(url);
    if (adresse.origin === UMGEBUNG.STAGING_METRIK_URL) {
      const frage = adresse.searchParams.get("query");
      if (stand.k6.length === 0) {
        stand.vorabFragen.push(frage);
        return messwertAntwort();
      }
      const nummer = stand.k6.length - 1;
      stand.metrikUrls.push({ adresse, frage, nummer, imK6: stand.imK6, kopf: optionen.headers, umleitung: optionen.redirect, frist: optionen.signal instanceof AbortSignal });
      const wert = messwert(frage, metrik(stand.k6[nummer].rate, stufenart(stand.k6)));
      const result = wert === null ? [] : [{ value: [0, String(wert)] }];
      return new Response(JSON.stringify({ status: "success", data: { result } }), { status: HTTP_OK });
    }
    stand.urls.push(url);
    if (adresse.origin === ERSATZ) return ersatz.abfrage(url, optionen);
    if (adresse.pathname === "/healthz") return new Response(JSON.stringify({ commit: COMMIT }), { status: HTTP_OK });
    if (adresse.pathname === "/auth/login") return new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } });
    return statusAntwort();
  };
  const fuehreAus = async (befehl, konfiguration) => {
    stand.k6.push(konfiguration);
    stand.imK6 = true;
    for (let takt = 0; t !== undefined && takt < K6_TAKTE; takt += 1) {
      t.mock.timers.tick(CPU_TAKT_MS);
      await ruhe();
    }
    stand.imK6 = false;
    uhr.ms += k6DauerS * MS_JE_SEKUNDE;
    const werte = ergebnisJeStufe(konfiguration.rate, stufenart(stand.k6));
    return konfiguration.belege ? { ...werte, anrufe: [] } : werte;
  };
  return { stand, optionen: { umgebung: UMGEBUNG, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, k6Befehl: ["k6"], jetztMs: () => uhr.ms, kerne: RUHENDER_RECHNER } };
}

const PLACE_CALL_BUDGET_MS = 2000;
const APP_LOGIN_BUDGET_MS = 1500;
const ergebnis = ({ fehler = 0.1, p95 = 200, statusP95 = 100, wartezeit = 3, verloren = 0, abgelehnt = 0 } = {}) => ({
  fehlerquoteProzent: fehler,
  verloreneAnrufe: verloren,
  abgelehnt,
  wartezeitSekunden: wartezeit,
  kundenwege: { bestandskunden: 0, neukunden: 1 },
  routen: [
    { name: "route_place_call", budgetMs: PLACE_CALL_BUDGET_MS, istMs: p95 },
    { name: "route_anruf_status", budgetMs: 500, istMs: statusP95 },
  ],
});

const raten = (stand) => stand.k6.map((konfig) => konfig.rate);

function melde(lauf, umgebung = { KURVE_DATEI: "kurve.json", GITHUB_STEP_SUMMARY: "zusammenfassung.md" }) {
  const dateien = {};
  const zeilen = [];
  const code = meldeLauf(lauf, umgebung, {
    schreibe: (pfad, text) => (dateien[pfad] = text),
    haengeAn: (pfad, text) => (dateien[pfad] = (dateien[pfad] ?? "") + text),
    ausgabe: (text) => zeilen.push(text),
  });
  return { code, dateien, zeilen, zusammenfassung: dateien["zusammenfassung.md"] };
}

test("A5 Stufen: ohne Engpass steigt der Lauf von 5 ueber 10 in Zehnerschritten bis 100 Anrufe je Minute, wiederholt 100 als Ueberlast und endet mit 5", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), GEFAHRENE_STUFEN);
  assert.ok(stand.k6.every((konfig) => konfig.art === "stress" && konfig.kundenweg === true && konfig.ziele[0] === STAGING_ADRESSE));
  assert.ok(stand.k6.every((konfig) => konfig.webhooks === undefined && konfig.tokens === undefined), "keine Stufe bekommt Webhooks oder ein festes Token");
  assert.equal(lauf.kurve.length, GEFAHRENE_STUFEN.length);
  assert.deepEqual([lauf.ersteGrenze, lauf.versagen, lauf.luecken], [undefined, undefined, []]);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("A5 Stufen: jede Stufe hat eine eigene Aufrufkennung, auch bei gleicher Uhr, damit keine E-Mail in zwei Stufen vorkommt", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
  await laufeOhneAbbruch(optionen);
  const kennungen = stand.k6.map((konfig) => konfig.aufrufkennung);
  assert.ok(kennungen.every((kennung) => typeof kennung === "string" && kennung.includes(String(JETZT_MS))), `Aufrufkennungen aus der Uhr, waren ${kennungen.join(", ")}`);
  assert.equal(new Set(kennungen).size, GEFAHRENE_STUFEN.length, `jede Stufe hat eine andere Aufrufkennung, waren ${kennungen.join(", ")}`);
});

test("A5 Stufen: reisst bei 40 die Fehlerquote, steigt die Last nicht weiter, der Lauf wiederholt 40 als Ueberlast und endet mit 5", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: (stufe) => ergebnis({ fehler: stufe >= 40 ? 0.7 : 0.1 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 40, 40, 5]);
  assert.equal(lauf.kurve.length, 7);
  assert.deepEqual(lauf.versagen, { stufe: 40, gruende: ["fehlerquote (Wert 0.7, Grenze 0.5)"] });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("A5 Stufen: ein verlorener Anruf beendet den Anstieg ebenfalls", async () => {
  const { stand, optionen } = aufbau({
    ergebnisJeStufe: (stufe) => ({ ...ergebnis(), verloreneAnrufe: stufe >= 40 ? 1 : 0 }),
  });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 40, 40, 5]);
  assert.deepEqual(lauf.versagen, { stufe: 40, gruende: ["verlorene_anrufe"] });
  assert.deepEqual(lauf.kurve[4].schwellen, ["verlorene_anrufe"]);
  assert.deepEqual(lauf.kurve[0].schwellen, []);
});

test("A5 Urteil: reisst schon Stufe 5, ist der Lauf rot, auch wenn Hermes sich danach erholt", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: (stufe, art) => ergebnis({ fehler: art === ANSTIEG ? 1 : 0.1 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 5, 5]);
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["fehlerquote"] });
  assert.equal(lauf.ergebnis.fehlerquoteProzent, 1, "das Ergebnis bleibt das der ersten Stufe");
  assert.equal(lauf.hoechsteStufeOhneEngpass, null, "keine Stufe hat gehalten");
  assert.deepEqual(lauf.erholung, ERHOLT);
  const { code, zeilen } = melde(lauf);
  assert.equal(code, 1);
  assert.equal(JSON.parse(zeilen[0]).hoechsteStufeOhneEngpass, null);
});

test("Stresslauf: reissen erste Stufe und Erholungsstufe, nennt das Urteil erst die Gruende der ersten Stufe und dann die fehlende Erholung", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: () => ergebnis({ fehler: 1 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["fehlerquote", "nicht_erholt:fehlerquote"] });
});

const KEINE_GRENZE = "Keine Grenze gerissen bis 100 Anrufe je Minute";
const KEIN_VERSAGEN = "Kein Versagen bis 100 Anrufe je Minute";
const kurvenTeil = (zusammenfassung) => zusammenfassung.split("## Ressourcen")[0];
const satzMit = (zusammenfassung, muster) => kurvenTeil(zusammenfassung).split("\n").filter((zeile) => muster.test(zeile));
const UEBER_GRENZE = /^(Erste|Keine) Grenze/;
const UEBER_VERSAGEN = /^(Kein )?Versagen/;
const abStufe = (ab, werte) => (stufe) => ergebnis(stufe >= ab ? werte : {});
const metrikAb = (ab, werte) => (stufe) => (stufe >= ab ? { ...RUHIG, ...werte } : RUHIG);
const BIS_30 = [5, 10, 20, 30, 30, 5];

const LANGSAMER_ODER_VERSAGT = [
  ["ist ab 20 nur die Statusabfrage zu langsam", { ergebnisJeStufe: abStufe(20, { statusP95: 501 }) }, GEFAHRENE_STUFEN, 10, "Erste Grenze bei 20 Anrufen je Minute: route_ueber_budget:route_anruf_status", KEIN_VERSAGEN],
  ["ist ab 20 nur die Wartezeit zu lang", { ergebnisJeStufe: abStufe(20, { wartezeit: 121 }) }, GEFAHRENE_STUFEN, 10, "Erste Grenze bei 20 Anrufen je Minute: wartezeit", KEIN_VERSAGEN],
  ["ist ab 20 nur die Ereignisschleife zu langsam", { metrik: metrikAb(20, { eventloop: 201 }) }, GEFAHRENE_STUFEN, 10, "Erste Grenze bei 20 Anrufen je Minute: eventloop_p99 (Wert 201, Grenze 200)", KEIN_VERSAGEN],
  ["ist ab 20 nur der aelteste Auftrag zu alt", { metrik: metrikAb(20, { alter: 121 }) }, GEFAHRENE_STUFEN, 10, "Erste Grenze bei 20 Anrufen je Minute: warteschlangenalter (Wert 121, Grenze 120)", KEIN_VERSAGEN],
  ["wartet nur bei 30 ein Datenbankzugriff", { metrik: (stufe) => ({ ...RUHIG, pool: stufe === 30 ? 1 : 0 }) }, GEFAHRENE_STUFEN, 20, "Erste Grenze bei 30 Anrufen je Minute: db_pool_wartend (Wert 1, Grenze 0)", KEIN_VERSAGEN],
  ["reisst ab 30 die Fehlerquote", { ergebnisJeStufe: abStufe(30, { fehler: 0.7 }) }, BIS_30, 20, "Erste Grenze bei 30 Anrufen je Minute: fehlerquote (Wert 0.7, Grenze 0.5)", "Versagen bei 30 Anrufen je Minute: fehlerquote (Wert 0.7, Grenze 0.5)"],
  ["geht bei 30 ein Anruf verloren", { ergebnisJeStufe: abStufe(30, { verloren: 1 }) }, BIS_30, 20, "Erste Grenze bei 30 Anrufen je Minute: verlorene_anrufe", "Versagen bei 30 Anrufen je Minute: verlorene_anrufe"],
  ["weist Hermes bei 30 drei Anrufe ab", { ergebnisJeStufe: abStufe(30, { abgelehnt: 3 }) }, BIS_30, 20, "Erste Grenze bei 30 Anrufen je Minute: abgelehnte_anrufe (Wert 3, Grenze 0)", "Versagen bei 30 Anrufen je Minute: abgelehnte_anrufe (Wert 3, Grenze 0)"],
  [
    "warten ab 20 Datenbankzugriffe und geht bei 40 ein Anruf verloren",
    { ergebnisJeStufe: abStufe(40, { verloren: 1 }), metrik: metrikAb(20, { pool: 2 }) },
    [5, 10, 20, 30, 40, 40, 5],
    10,
    "Erste Grenze bei 20 Anrufen je Minute: db_pool_wartend (Wert 2, Grenze 0)",
    "Versagen bei 40 Anrufen je Minute: verlorene_anrufe",
  ],
  ["reisst die Fehlerquote erst bei 100", { ergebnisJeStufe: abStufe(100, { fehler: 0.7 }) }, GEFAHRENE_STUFEN, 90, "Erste Grenze bei 100 Anrufen je Minute: fehlerquote (Wert 0.7, Grenze 0.5)", "Versagen bei 100 Anrufen je Minute: fehlerquote (Wert 0.7, Grenze 0.5)"],
  ["haelt Hermes alles aus", {}, GEFAHRENE_STUFEN, 100, KEINE_GRENZE, KEIN_VERSAGEN],
];

for (const [name, werte, erwarteteRaten, hoechste, grenze, versagen] of LANGSAMER_ODER_VERSAGT) {
  test(`Stresslauf: ${name}, faehrt der Lauf ${erwarteteRaten.join(", ")}, und der Bericht sagt "${grenze}" und "${versagen}"`, async () => {
    const { stand, optionen } = aufbau(werte);
    const lauf = await laufeOhneAbbruch(optionen);
    assert.deepEqual(raten(stand), erwarteteRaten);
    assert.deepEqual(lauf.erholung, ERHOLT);
    const { code, zeilen, zusammenfassung } = melde(lauf);
    assert.equal(code, 0);
    assert.deepEqual([satzMit(zusammenfassung, UEBER_GRENZE), satzMit(zusammenfassung, UEBER_VERSAGEN)], [[grenze], [versagen]]);
    assert.equal(JSON.parse(zeilen[0]).hoechsteStufeOhneEngpass, hoechste);
    assert.match(zusammenfassung, new RegExp(`^.*höchste Stufe ohne Engpass: ${hoechste}\\b`, "im"));
  });
}

test("Stresslauf: ergebnis.json nennt erste Grenze, Versagen und nicht gemessene Werte je mit Stufe und Gruenden", async () => {
  const { optionen } = aufbau({
    ergebnisJeStufe: abStufe(40, { abgelehnt: 3 }),
    metrik: (stufe) => ({ ...RUHIG, eventloop: stufe === 10 ? null : RUHIG.eventloop, pool: stufe === 20 ? 2 : 0 }),
  });
  const lauf = await laufeOhneAbbruch(optionen);
  const { ersteGrenze, versagen, luecken } = JSON.parse(melde(lauf, { ERGEBNIS_DATEI: "ergebnis.json", ART: "stress" }).dateien["ergebnis.json"]);
  assert.deepEqual(
    { ersteGrenze, versagen, luecken },
    {
      ersteGrenze: { stufe: 20, gruende: ["db_pool_wartend (Wert 2, Grenze 0)"] },
      versagen: { stufe: 40, gruende: ["abgelehnte_anrufe (Wert 3, Grenze 0)"] },
      luecken: [{ stufe: 10, gruende: [`eventloop_p99 (${fehlenderWert(lauf.kurve[1], "eventloopP99Ms")})`] }],
    },
  );
});

const OB_ANRUFE_SCHEITERTEN = [
  ["die Fehlerquote", { fehlerquoteProzent: undefined }],
  ["die Zahl verlorener Anrufe", { verloreneAnrufe: undefined }],
];
const nurIm30erAnstieg = (werte) => (stufe, art) => (stufe === 30 && art === ANSTIEG ? { ...ergebnis(), ...werte } : ergebnis());

for (const [name, werte] of OB_ANRUFE_SCHEITERTEN) {
  test(`Stresslauf: fehlt bei 30 ${name}, steigt die Last nicht weiter, und der Bericht behauptet weder ein Versagen noch das Gegenteil`, async () => {
    const { stand, optionen } = aufbau({ ergebnisJeStufe: nurIm30erAnstieg(werte) });
    const lauf = await laufeOhneAbbruch(optionen);
    assert.deepEqual(raten(stand), BIS_30);
    assert.equal(lauf.hoechsteStufeOhneEngpass, 20);
    const { zusammenfassung } = melde(lauf);
    assert.deepEqual(satzMit(zusammenfassung, UEBER_VERSAGEN), []);
    const satz = satzMit(zusammenfassung, /ob Anrufe scheiterten/).join("\n");
    for (const teil of [/\b30\b/, /nicht gemessen/, /stieg deshalb nicht weiter/]) assert.match(satz, teil);
  });
}

test("Stresslauf: fehlt bei 30 die Zahl verlorener Anrufe, weist Hermes dort aber 4 Anrufe ab, nennt der Bericht das Versagen", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: nurIm30erAnstieg({ verloreneAnrufe: undefined, abgelehnt: 4 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), BIS_30);
  assert.deepEqual(satzMit(melde(lauf).zusammenfassung, UEBER_VERSAGEN), ["Versagen bei 30 Anrufen je Minute: abgelehnte_anrufe (Wert 4, Grenze 0)"]);
});

test("Stresslauf: verliert erst die Wiederholung von 100 einen Anruf, nennt der Bericht 100 als Versagen", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: (stufe, art) => ergebnis({ verloren: art === UEBERLAST ? 1 : 0 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.equal(lauf.hoechsteStufeOhneEngpass, 100);
  assert.deepEqual(satzMit(melde(lauf).zusammenfassung, UEBER_VERSAGEN), ["Versagen bei 100 Anrufen je Minute: verlorene_anrufe"]);
});

test("Stresslauf: reisst erst die Wiederholung von 100, gibt es keine erste Grenze, und nur der Kurvenpunkt der Ueberlaststufe zeigt den Riss", async () => {
  const { optionen } = aufbau({ metrik: (stufe, art) => ({ ...RUHIG, pool: art === UEBERLAST ? 4 : 0 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.equal(lauf.ersteGrenze, undefined);
  assert.equal(lauf.hoechsteStufeOhneEngpass, 100);
  assert.deepEqual(lauf.kurve.map((eintrag) => eintrag.dbPoolWartend), [...STUFEN_JE_MINUTE.map(() => 0), 4, 0]);
  const { code, zusammenfassung } = melde(lauf);
  assert.equal(code, 0);
  assert.deepEqual(satzMit(zusammenfassung, UEBER_GRENZE), [KEINE_GRENZE]);
});

const reisstBei30 = (inErholung = {}, inUeberlast = {}) => (stufe, art) => {
  if (art === ERHOLUNG) return ergebnis(inErholung);
  if (art === UEBERLAST) return ergebnis(inUeberlast);
  return ergebnis({ fehler: stufe === 30 ? 0.7 : 0.1 });
};
const inErholung = (werte) => (stufe, art) => (art === ERHOLUNG ? { ...RUHIG, ...werte } : RUHIG);
const zeileMit = (text, wort) => text.split("\n").find((zeile) => zeile.includes(wort)) ?? assert.fail(`keine Zeile mit ${wort} in: ${text}`);

test("Stresslauf: war der Stau zu Beginn der Erholungsstufe noch da, ist an ihrem Ende aber abgebaut, gilt Hermes als erholt", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: reisstBei30(), metrik: inErholung({ pool: 5, alter: 300, poolAmEnde: 0, alterAmEnde: 120 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(lauf.erholung, ERHOLT);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  const { code, zeilen, zusammenfassung, dateien } = melde(lauf);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(zeilen[0]).erholung, ERHOLT);
  assert.match(zusammenfassung, /Erholt: ja/);
  const letzter = JSON.parse(dateien["kurve.json"]).at(-1);
  assert.deepEqual([letzter.dbPoolWartend, letzter.dbPoolWartendAmEnde, letzter.warteschlangeAlterS, letzter.warteschlangeAlterSAmEnde], [5, 0, 300, 120]);
});

const NICHT_ERHOLT = [
  ["liegt die Fehlerquote bei 0,7 Prozent", { fehler: 0.7 }, {}, ["fehlerquote"]],
  ["geht ein Anruf verloren", { verloren: 1 }, {}, ["verlorene_anrufe"]],
  ["ist place_call zu langsam", { p95: PLACE_CALL_BUDGET_MS + 1 }, {}, ["route_ueber_budget:route_place_call"]],
  ["wartet am Ende ein Datenbankzugriff", {}, { poolAmEnde: 1 }, ["db_pool_wartend"]],
  ["ist der aelteste Auftrag am Ende 121 s alt", {}, { alterAmEnde: 121 }, ["warteschlangenalter"]],
  ["reisst alles zugleich", { fehler: 0.7, verloren: 1 }, { poolAmEnde: 1, alterAmEnde: 121 }, ["db_pool_wartend", "fehlerquote", "verlorene_anrufe", "warteschlangenalter"]],
  ["fehlt der Endwert der wartenden Datenbankzugriffe", {}, { poolAmEnde: null }, ["db_pool_wartend"]],
  ["fehlt der Endwert des Warteschlangenalters", {}, { alterAmEnde: null }, ["warteschlangenalter"]],
];

for (const [name, ergebnisWerte, endwerte, gruende] of NICHT_ERHOLT) {
  test(`Stresslauf: ${name}, obwohl die Last wieder klein ist, endet der Lauf rot und nennt ${gruende.join(", ")}`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: reisstBei30(ergebnisWerte), metrik: inErholung(endwerte) });
    const lauf = await laufeOhneAbbruch(optionen);
    assert.equal(lauf.erholung?.erholt, false);
    assert.deepEqual(lauf.erholung.gruende.toSorted(), gruende);
    assert.deepEqual(lauf.urteil, { gruen: false, gruende: lauf.erholung.gruende.map((grund) => `nicht_erholt:${grund}`) });
    const { code, zeilen, zusammenfassung } = melde(lauf);
    assert.equal(code, 1);
    assert.deepEqual(JSON.parse(zeilen[0]).erholung, lauf.erholung);
    const zeile = zeileMit(zusammenfassung, "Erholt: nein");
    for (const grund of gruende) assert.ok(zeile.includes(grund), `${grund} steht in: ${zeile}`);
  });
}

test("Stresslauf: Fehlerquote und verlorene Anrufe der Ueberlaststufe stehen im Ergebnis und in der Zusammenfassung, machen den Lauf aber nicht rot", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: reisstBei30({}, { fehler: 12.5, verloren: 7 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  const erwartet = { anrufeJeMinute: 30, fehlerquoteProzent: 12.5, verloreneAnrufe: 7 };
  assert.deepEqual(lauf.ueberlast, erwartet);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  const { code, zeilen, zusammenfassung } = melde(lauf);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(zeilen[0]).ueberlast, erwartet);
  const zeile = zeileMit(zusammenfassung, "Überlast");
  for (const wert of [/\b30\b/, /\b12[.,]5\b/, /\b7\b/]) assert.match(zeile, wert);
});

test("Stresslauf: startet in der Ueberlast kein Anruf, sind ihre Werte nicht messbar statt 0", async () => {
  const ohneAnruf = { ...ergebnis(), fehlerquoteProzent: undefined, verloreneAnrufe: undefined };
  const { optionen } = aufbau({ ergebnisJeStufe: (stufe, art) => (art === UEBERLAST ? ohneAnruf : reisstBei30()(stufe, art)) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(lauf.ueberlast, { anrufeJeMinute: 30, fehlerquoteProzent: null, verloreneAnrufe: null });
  assert.match(zeileMit(melde(lauf).zusammenfassung, "Überlast"), /nicht messbar/);
});

const OHNE_REIHE = Object.freeze({ eventloop: null, pool: null, alter: null });

test("Stresslauf: meldet Hermes in der Ueberlast keine Messwerte, laeuft der Test weiter und kann die Erholung noch feststellen", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: reisstBei30(), metrik: (stufe, art) => (art === UEBERLAST ? OHNE_REIHE : RUHIG) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), BIS_30);
  const { eventloopP99Ms, dbPoolWartend, warteschlangeAlterS } = lauf.kurve.at(-2);
  assert.deepEqual([eventloopP99Ms, dbPoolWartend, warteschlangeAlterS], [null, null, null]);
  assert.deepEqual(lauf.erholung, ERHOLT);
});

test("Stresslauf: meldet Hermes nach der Ueberlast gar keine Messwerte mehr, bricht der Lauf nicht ab, sondern endet als nicht erholt", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: reisstBei30(), metrik: inErholung(OHNE_REIHE) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.equal(lauf.erholung?.erholt, false);
  for (const grund of ["db_pool_wartend", "warteschlangenalter"]) assert.ok(lauf.erholung.gruende.includes(grund), `${grund} fehlt in ${lauf.erholung.gruende.join(", ")}`);
  assert.equal(melde(lauf).code, 1);
});

test("Stresslauf: die Kurvendatei enthaelt alle Stufen in Fahrreihenfolge und kennzeichnet nur Ueberlast und Erholung", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: reisstBei30() });
  const kurve = JSON.parse(melde(await laufeOhneAbbruch(optionen)).dateien["kurve.json"]);
  assert.deepEqual(
    kurve.map((eintrag) => [eintrag.anrufeJeMinute, eintrag.stufenart]),
    [[5, undefined], [10, undefined], [20, undefined], [30, undefined], [30, "ueberlast"], [5, "erholung"]],
  );
});

test("A6 Kurve: je Stufe Anrufe je Minute, Kundenwege, Fehlerquote, http p95, Eventloop p99, Pool wartend, Warteschlangenalter und hoechste CPU des Ersatzes", async (t) => {
  const { optionen } = aufbau({
    ergebnisJeStufe: (stufe) => ({ ...ergebnis({ fehler: stufe / 1000, p95: 0, statusP95: stufe * 15 }), kundenwege: { bestandskunden: stufe * 3 - 1, neukunden: 1 } }),
    metrik: (stufe) => ({ eventloop: stufe + 1, pool: 0, alter: stufe + 2 }),
    t,
    cpuJeStufe: (stufe) => stufe * CPU_JE_ANRUF_JE_MINUTE,
  });
  const lauf = await laufeOhneAbbruch(optionen);
  const { ressourcen, ...punktDerStufe } = lauf.kurve[1];
  assert.deepEqual(ressourcen?.ersatz.cpuProzent, { durchschnitt: 20, hoechst: 20, messungen: K6_TAKTE });
  assert.deepEqual(punktDerStufe, {
    anrufeJeMinute: 10,
    kundenwege: { bestandskunden: 29, neukunden: 1 },
    fehlerquoteProzent: 0.01,
    httpP95Ms: 150,
    eventloopP99Ms: 11,
    dbPoolWartend: 0,
    warteschlangeAlterS: 12,
    abgelehnteAnrufe: 0,
    ersatzCpuHoechstProzent: 20,
    schwellen: [],
  });
});

const mitRouten = (abweichend) => {
  const gemessen = { route_place_call: 900, route_anruf_status: 100, route_anruf_ergebnis: 95, route_kontostand: 90, route_app_login: 80, ...abweichend };
  const budgets = { route_place_call: PLACE_CALL_BUDGET_MS, route_anruf_status: 500, route_anruf_ergebnis: 500, route_kontostand: 1000, route_app_login: APP_LOGIN_BUDGET_MS };
  return { ...ergebnis(), routen: Object.entries(budgets).map(([name, budgetMs]) => ({ name, budgetMs, istMs: gemessen[name] })) };
};

const ANTEIL_VON_HERMES = [
  ["place_call braucht 900 ms, das ist die uebliche Wartezeit auf ElevenLabs", {}, 100, undefined],
  ["place_call braucht 2000 ms, davon 1000 ms in Hermes", { route_place_call: 2000 }, 1000, undefined],
  ["place_call braucht 2001 ms, davon 1001 ms in Hermes", { route_place_call: 2001 }, 1001, 1001],
  ["der Login braucht 1500 ms, davon 1000 ms in Hermes", { route_app_login: 1500 }, 1000, undefined],
  ["der Login braucht 1501 ms, davon 1001 ms in Hermes", { route_app_login: 1501 }, 1001, 1001],
  ["der Kontostand wartet auf keinen Anbieter und braucht 1001 ms", { route_kontostand: 1001 }, 1001, 1001],
];

const gruendeHttpP95 = ({ ersteGrenze }) => (ersteGrenze?.gruende ?? []).filter((grund) => grund.startsWith("http_p95"));

for (const [name, routen, httpP95Ms, zuViel] of ANTEIL_VON_HERMES) {
  test(`Stresslauf: ${name}: ${zuViel === undefined ? "keine Grenze" : "erste Grenze http_p95"}, die Kurve nennt ${httpP95Ms} ms`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: () => mitRouten(routen) });
    const lauf = await laufeOhneAbbruch(optionen);
    assert.deepEqual([...new Set(lauf.kurve.map((eintrag) => eintrag.httpP95Ms))], [httpP95Ms], "die Kurve zeigt den Anteil von Hermes ohne die nachgespielte Wartezeit der Anbieter");
    assert.equal(lauf.ersteGrenze?.stufe, zuViel === undefined ? undefined : 5);
    assert.deepEqual(gruendeHttpP95(lauf), zuViel === undefined ? [] : [`http_p95 (Wert ${zuViel}, Grenze 1000)`]);
  });
}

const ERSTE_STUFE = 0;
const UEBERLASTSTUFE = STUFEN_JE_MINUTE.length;
const ROUTE_ZU_LANGSAM = "route_ueber_budget:route_anruf_ergebnis";
const inUeberlast = (stufe, art) => art === UEBERLAST;
const inErsterStufe = (stufe, art) => stufe === 5 && art === ANSTIEG;
const ANTEIL_BEI_GET_CALL_RESULT = [
  ["in der Ueberlast 5000 ms, davon 4000 ms Warten auf das Sprachmodell", UEBERLASTSTUFE, inUeberlast, 5000, 1000, undefined],
  ["in der Ueberlast 5001 ms, davon 4000 ms Warten auf das Sprachmodell", UEBERLASTSTUFE, inUeberlast, 5001, 1001, undefined],
  ["im Anstieg 1000 ms, alles davon in Hermes", ERSTE_STUFE, inErsterStufe, 1000, 1000, [ROUTE_ZU_LANGSAM]],
  ["im Anstieg 1001 ms, alles davon in Hermes", ERSTE_STUFE, inErsterStufe, 1001, 1001, ["http_p95 (Wert 1001, Grenze 1000)", ROUTE_ZU_LANGSAM]],
];

for (const [name, langsameStufe, langsam, gemessenMs, httpP95Ms, gruende] of ANTEIL_BEI_GET_CALL_RESULT) {
  test(`Stresslauf: get_call_result braucht ${name}: die Kurve nennt ${httpP95Ms} ms`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: (stufe, art) => mitRouten(langsam(stufe, art) ? { route_anruf_ergebnis: gemessenMs } : {}) });
    const lauf = await laufeOhneAbbruch(optionen);
    assert.equal(lauf.kurve[langsameStufe].httpP95Ms, httpP95Ms);
    const genannt = lauf.ersteGrenze?.gruende;
    assert.deepEqual(genannt?.toSorted(), gruende);
  });
}

test("Stresslauf: fehlt der Messwert von place_call in jeder Stufe, gilt er als nicht gemessen statt als Grenze oder 0 ms, und der Lauf ist rot", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: () => mitRouten({ route_place_call: undefined }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), GEFAHRENE_STUFEN);
  assert.equal(lauf.ersteGrenze, undefined);
  assert.deepEqual(lauf.luecken.map(({ stufe }) => stufe), STUFEN_JE_MINUTE);
  const [inStufe5] = lauf.luecken;
  assert.match(inStufe5.gruende.join(", "), /route_place_call/);
  assert.equal(lauf.hoechsteStufeOhneEngpass, null);
  assert.deepEqual(lauf.urteil, { gruen: false, gruende: ["messwert_fehlt:route_place_call", "nicht_erholt:messwert_fehlt:route_place_call"] });
});

test("H2 Kurve: jeder Kurvenpunkt traegt die hoechste CPU des Ersatzes waehrend genau seiner Stufe", async (t) => {
  const { optionen } = aufbau({ ergebnisJeStufe: () => ergebnis(), t, cpuJeStufe: (stufe) => stufe * CPU_JE_ANRUF_JE_MINUTE });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(
    lauf.kurve.map((eintrag) => [eintrag.anrufeJeMinute, eintrag.ersatzCpuHoechstProzent]),
    GEFAHRENE_STUFEN.map((stufe) => [stufe, stufe * CPU_JE_ANRUF_JE_MINUTE]),
    "die Vorabpruefung und andere Stufen zaehlen nicht in den Punkt",
  );
});

const hoechstwertFragen = (stand, name) => stand.metrikUrls.filter(({ frage }) => istHoechstwert(frage) && frage.includes(name));
const istEndwert = (frage) => frage.startsWith("max(last_over_time(") && !frage.includes("eventloop");
const fensterS = ({ frage }) => {
  const treffer = frage.match(/^max_over_time\(max\(\w+(?:\{[^}]*\})?\)\[(\d+)s:\]\)$/);
  assert.ok(treffer, `Fenster in Sekunden, Abfrage war ${frage}`);
  return Number(treffer[1]);
};

for (const name of KURVEN_METRIKEN) {
  test(`A6 Metriken: ${name} wird je Stufe einmal mit Token gefragt, als Maximum ueber mindestens die 3 Minuten Last der Stufe`, async () => {
    const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
    await laufeOhneAbbruch(optionen);
    const fragen = hoechstwertFragen(stand, name);
    assert.deepEqual(fragen.map(({ nummer }) => nummer), GEFAHRENE_STUFEN.map((stufe, nummer) => nummer));
    for (const eintrag of fragen) {
      const { adresse, kopf, umleitung, frist } = eintrag;
      assert.deepEqual({ pfad: adresse.pathname, kopf, umleitung, frist }, { pfad: "/api/v1/query", kopf: { authorization: "Bearer metrik-token-nur-im-test" }, umleitung: "error", frist: true });
      assert.ok(fensterS(eintrag) >= STUFE_LAST_S, `das Fenster deckt mindestens die 3 Minuten Last, war ${fensterS(eintrag)} s`);
    }
  });

  test(`A6 Metriken: dauert eine Stufe samt Auslauf 9 Minuten, deckt das Fenster von ${name} die ganze Stufe ab dem Start von k6`, async () => {
    const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis(), k6DauerS: STUFE_MIT_AUSLAUF_S });
    await laufeOhneAbbruch(optionen);
    const fragen = hoechstwertFragen(stand, name);
    assert.equal(fragen.length, GEFAHRENE_STUFEN.length);
    for (const eintrag of fragen) assert.ok(fensterS(eintrag) >= STUFE_MIT_AUSLAUF_S, `die Lastphase am Anfang der Stufe liegt im Fenster, war ${fensterS(eintrag)} s fuer ${STUFE_MIT_AUSLAUF_S} s Stufe`);
  });
}

test("Stresslauf: die Endwerte der Erholungsstufe werden nach ihrem Ende gefragt, und das Fenster reicht nicht in die Ueberlast zurueck", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: reisstBei30() });
  await laufeOhneAbbruch(optionen);
  const fragen = stand.metrikUrls.filter(({ frage, nummer }) => istEndwert(frage) && nummer === stand.k6.length - 1);
  const gelesen = fragen.map(({ frage }) => frage.match(/^max\(last_over_time\((\w+)\{instance=~"[^"]+"\}\[(\d+)s\]\)\)$/) ?? assert.fail(`letzter Wert je Instanz, davon der hoechste, Abfrage war ${frage}`));
  assert.deepEqual(gelesen.map(([, name]) => name).toSorted(), ["hermes_db_pool_waiting", "hermes_queue_oldest_age_seconds"]);
  for (const [, , fenster] of gelesen) {
    assert.ok(Number(fenster) >= MESSTAKT_S && Number(fenster) < STUFE_LAST_S, `mindestens ein Messtakt von ${MESSTAKT_S} s und kuerzer als die Stufe, war ${fenster} s`);
  }
  for (const { imK6, kopf, umleitung, frist } of fragen) {
    assert.deepEqual({ imK6, kopf, umleitung, frist }, { imK6: false, kopf: { authorization: "Bearer metrik-token-nur-im-test" }, umleitung: "error", frist: true });
  }
});

test("Stresslauf: der Stau am Ende der Erholungsstufe wird gleich nach der Last gelesen, nicht erst nach einer langsamen Antwort des Ersatz-Servers", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: reisstBei30() });
  let gefragtBeiAntwort;
  const abfrage = async (url, anfrage) => {
    if (url === `${ERSATZ}/status` && !stand.imK6 && raten(stand).length === BIS_30.length) {
      await ruhe();
      gefragtBeiAntwort = stand.metrikUrls.filter(({ frage, nummer }) => istEndwert(frage) && nummer === BIS_30.length - 1).length;
    }
    return optionen.abfrage(url, anfrage);
  };
  await laufeOhneAbbruch({ ...optionen, abfrage });
  assert.equal(gefragtBeiAntwort, 2, "wartende Datenbankzugriffe und Warteschlangenalter sind gefragt, waehrend der Ersatz-Server noch nicht geantwortet hat");
});

test("A6 Ausgabe: Kurve als JSON-Artefakt, erste Grenze samt Stufe in der Zusammenfassung", async () => {
  const { optionen } = aufbau({ metrik: (stufe) => ({ ...RUHIG, pool: stufe === 30 ? 3 : 0 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  const { code, dateien, zeilen, zusammenfassung } = melde(lauf);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(dateien["kurve.json"]), lauf.kurve);
  assert.match(zusammenfassung, /^Erste Grenze bei 30 Anrufen je Minute: db_pool_wartend \(Wert 3, Grenze 0\)$/m);
  assert.equal(zeilen.length, 1);
});

test("A6 Ausgabe: reisst nichts, sagt die Zusammenfassung das bis 100 Anrufe je Minute, die Kurve liegt unter dem Standardnamen", async () => {
  const { optionen } = aufbau({});
  const lauf = await laufeOhneAbbruch(optionen);
  const { dateien } = melde(lauf, { GITHUB_STEP_SUMMARY: "z.md" });
  assert.match(dateien["z.md"], /^## Kapazitätskurve\n\n/);
  assert.deepEqual(satzMit(dateien["z.md"], UEBER_GRENZE), [KEINE_GRENZE]);
  assert.deepEqual(JSON.parse(dateien["kapazitaetskurve.json"]), lauf.kurve);
});

test("A6 Ausgabe: sind bei 30 Anrufe verloren und die Wartezeit zu lang, nennt die erste Grenze beides und das Versagen nur den verlorenen Anruf", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: (stufe) => (stufe === 30 ? ergebnis({ verloren: 1, wartezeit: 121 }) : ergebnis()) });
  const { zusammenfassung } = melde(await laufeOhneAbbruch(optionen));
  const [grenze] = satzMit(zusammenfassung, UEBER_GRENZE);
  for (const teil of [/^Erste Grenze bei 30 Anrufen je Minute: /, /verlorene_anrufe/, /wartezeit/]) assert.match(grenze, teil);
  assert.deepEqual(satzMit(zusammenfassung, UEBER_VERSAGEN), ["Versagen bei 30 Anrufen je Minute: verlorene_anrufe"]);
});

test("A6 Ausgabe: ohne GITHUB_STEP_SUMMARY wird nur die Kurve geschrieben", async () => {
  const { optionen } = aufbau({});
  const { dateien } = melde(await laufeOhneAbbruch(optionen), {});
  assert.deepEqual(Object.keys(dateien), ["kapazitaetskurve.json"]);
});

test("A6 Ausgabe: rotes Urteil gibt Exit 1, ohne Kurve gibt es keine Datei", () => {
  const dateien = [];
  const werkzeug = { schreibe: (pfad) => dateien.push(pfad), haengeAn: (pfad) => dateien.push(pfad), ausgabe: () => undefined };
  const code = meldeLauf({ ergebnis: {}, urteil: { gruen: false, gruende: ["x"] } }, { KURVE_DATEI: "k.json", GITHUB_STEP_SUMMARY: "z.md" }, werkzeug);
  assert.equal(code, 1);
  assert.deepEqual(dateien, []);
});

test("A5 A6 Abbruch: ohne Metrik-Zugang bricht der Stresslauf vor dem ersten Request ab", async () => {
  for (const name of ["STAGING_METRIK_URL", "STAGING_METRIK_TOKEN"]) {
    const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
    const umgebung = { ...UMGEBUNG, [name]: " " };
    await assert.rejects(fuehreMitRenderAus({ ...optionen, umgebung }), new RegExp(`Staging-Lastlauf abgebrochen: .*\\b${name}(?![A-Z])`));
    assert.deepEqual(stand.urls, []);
    assert.deepEqual(stand.k6, []);
  }
});

test("A5 A6 Abbruch: eine unlesbare Metrik-Antwort bricht den Stresslauf ab statt zu raten", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
  const abfrage = async (url, kopf) => (new URL(url).origin === UMGEBUNG.STAGING_METRIK_URL ? new Response("{}", { status: HTTP_OK }) : optionen.abfrage(url, kopf));
  await assert.rejects(fuehreMitRenderAus({ ...optionen, abfrage }), /Staging-Lastlauf abgebrochen: metrik_unlesbar/);
  assert.equal(stand.k6.length, 0, "der Lauf endet, bevor ein Kunde entsteht");
});

const METRIK_FEHLER = [
  ["Antwort 500 mit gueltigem Koerper", async () => new Response(JSON.stringify({ data: { result: [{ value: [0, "1"] }] } }), { status: 500 }), "metrik_unlesbar"],
  ["Antwort ohne Reihe", async () => new Response(JSON.stringify({ data: { result: [] } }), { status: HTTP_OK }), "metrik_unlesbar"],
  ["Antwort kein JSON", async () => new Response("kein json", { status: HTTP_OK }), "metrik_unlesbar"],
  ["Verbindung scheitert", async () => Promise.reject(new Error("netz")), "metrik_nicht_erreichbar"],
];

for (const [name, antwort, grund] of METRIK_FEHLER) {
  test(`A5 A6 Abbruch: Metrik ${name} bricht mit ${grund} ab`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
    const abfrage = async (url, kopf) => (new URL(url).origin === UMGEBUNG.STAGING_METRIK_URL ? antwort() : optionen.abfrage(url, kopf));
    await assert.rejects(fuehreMitRenderAus({ ...optionen, abfrage }), new RegExp(`Staging-Lastlauf abgebrochen: ${grund}`));
  });
}

const GRAFANA_AUSFALL = METRIK_FEHLER.filter(([name]) => name !== "Antwort ohne Reihe");
const mitAusfall = ({ stand, optionen }, faelltAus, antwort) => ({
  ...optionen,
  abfrage: async (url, anfrage) => (new URL(url).origin === UMGEBUNG.STAGING_METRIK_URL && faelltAus(stand.k6) ? antwort() : optionen.abfrage(url, anfrage)),
});
const nurInStufe20 = (gefahren) => gefahren.at(-1)?.rate === 20;
const nurInUeberlast = (gefahren) => gefahren.length > 0 && stufenart(gefahren) === UEBERLAST;
const serverwerte = ({ eventloopP99Ms, dbPoolWartend, warteschlangeAlterS }) => [eventloopP99Ms, dbPoolWartend, warteschlangeAlterS];
const OHNE_WERTE = [null, null, null];

function fehlenderWert({ ressourcen }, name) {
  const wert = ressourcen.server?.[name];
  return wert?.nichtGemessen ?? assert.fail(`ressourcen.server nennt, warum ${name} nicht gemessen ist, war: ${JSON.stringify(wert)}`);
}

function nenntFehlendenWert(zusammenfassung, { groesse, stufe, grund }) {
  assert.doesNotMatch(kurvenTeil(zusammenfassung), /\bnull\b/);
  const saetze = satzMit(zusammenfassung, /nicht gemessen/);
  assert.ok(
    saetze.some((satz) => new RegExp(`\\b${stufe}\\b`).test(satz) && satz.includes(`${groesse} (${grund})`)),
    `"${groesse} (${grund})" steht mit Stufe ${stufe} als nicht gemessen da, war: ${saetze.join(" | ")}`,
  );
}

const nenntKeineGrenze = (zusammenfassung) => assert.doesNotMatch(kurvenTeil(zusammenfassung), /Erste Grenze bei/, "ein fehlender Messwert ist keine Grenze");

for (const [name, antwort, grund] of METRIK_FEHLER) {
  test(`Stresslauf: liefert Grafana nach Stufe 20 keine Messwerte (${name}), steigt die Last weiter bis 100, und der Bericht nennt den fehlenden Wert statt einer Grenze`, async () => {
    const welt = aufbau({});
    const lauf = await laufeOhneAbbruch(mitAusfall(welt, nurInStufe20, antwort));
    assert.deepEqual(raten(welt.stand), GEFAHRENE_STUFEN);
    assert.equal(lauf.hoechsteStufeOhneEngpass, 100);
    assert.deepEqual(lauf.kurve.map(serverwerte), GEFAHRENE_STUFEN.map((stufe) => (stufe === 20 ? OHNE_WERTE : [RUHIG.eventloop, RUHIG.pool, RUHIG.alter])));
    const { code, zusammenfassung } = melde(lauf);
    assert.deepEqual([lauf.urteil, code], [{ gruen: true, gruende: [] }, 0]);
    const nichtGemessen = fehlenderWert(lauf.kurve[2], "eventloopP99Ms");
    if (name !== "Antwort ohne Reihe") assert.ok(nichtGemessen.startsWith(grund), nichtGemessen);
    nenntFehlendenWert(zusammenfassung, { groesse: "eventloop_p99", stufe: 20, grund: nichtGemessen });
    nenntKeineGrenze(zusammenfassung);
  });
}

test("Stresslauf: fehlen in Stufe 20 nur die wartenden Datenbankzugriffe, nennt die Zusammenfassung genau diese Groesse", async () => {
  const { stand, optionen } = aufbau({ metrik: (stufe) => (stufe === 20 ? { ...RUHIG, pool: null } : RUHIG) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), GEFAHRENE_STUFEN);
  assert.deepEqual(serverwerte(lauf.kurve[2]), [RUHIG.eventloop, null, RUHIG.alter]);
  const { zusammenfassung } = melde(lauf);
  nenntFehlendenWert(zusammenfassung, { groesse: "db_pool_wartend", stufe: 20, grund: fehlenderWert(lauf.kurve[2], "dbPoolWartend") });
  nenntKeineGrenze(zusammenfassung);
});

const SCHWELLE_OHNE_MESSWERT = [
  ["geht ein Anruf verloren", { verloren: 1 }, "verlorene_anrufe"],
  ["ist die Statusabfrage zu langsam", { statusP95: 600 }, "route_ueber_budget:route_anruf_status"],
];

for (const [name, werte, schwelle] of SCHWELLE_OHNE_MESSWERT) {
  test(`Stresslauf: ${name} und fehlt in derselben Stufe ein Messwert, nennt die Zusammenfassung beides`, async () => {
    const { optionen } = aufbau({
      ergebnisJeStufe: (stufe) => ergebnis(stufe === 20 ? werte : {}),
      metrik: (stufe) => (stufe === 20 ? { ...RUHIG, eventloop: null } : RUHIG),
    });
    const lauf = await laufeOhneAbbruch(optionen);
    const { zusammenfassung } = melde(lauf);
    nenntFehlendenWert(zusammenfassung, { groesse: "eventloop_p99", stufe: 20, grund: fehlenderWert(lauf.kurve[2], "eventloopP99Ms") });
    assert.deepEqual(satzMit(zusammenfassung, UEBER_GRENZE), [`Erste Grenze bei 20 Anrufen je Minute: ${schwelle}`]);
  });
}

test("Stresslauf: fehlt ein Messwert und reisst in derselben Stufe eine andere Groesse, nennt die Zusammenfassung die gemessene als erste Grenze", async () => {
  const { stand, optionen } = aufbau({ metrik: (stufe) => (stufe === 20 ? { ...RUHIG, eventloop: null, pool: 3 } : RUHIG) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), GEFAHRENE_STUFEN);
  assert.deepEqual(satzMit(melde(lauf).zusammenfassung, UEBER_GRENZE), ["Erste Grenze bei 20 Anrufen je Minute: db_pool_wartend (Wert 3, Grenze 0)"]);
});

for (const [name, antwort] of GRAFANA_AUSFALL) {
  test(`Stresslauf: faellt Grafana nur nach der Ueberlaststufe aus (${name}), wird die Erholung trotzdem festgestellt`, async () => {
    const welt = aufbau({ ergebnisJeStufe: reisstBei30() });
    const lauf = await laufeOhneAbbruch(mitAusfall(welt, nurInUeberlast, antwort));
    assert.deepEqual(raten(welt.stand), BIS_30);
    assert.deepEqual(serverwerte(lauf.kurve.at(-2)), OHNE_WERTE);
    assert.deepEqual([lauf.erholung, melde(lauf).code], [ERHOLT, 0]);
  });
}

const OHNE_BELEG = [
  ["erst nach der Erholungsstufe", BIS_30, (gefahren) => gefahren.length === BIS_30.length, reisstBei30()],
  ["ab der ersten Stufe", GEFAHRENE_STUFEN, (gefahren) => gefahren.length > 0, () => ergebnis()],
];

for (const [wann, erwarteteRaten, faelltAus, ergebnisJeStufe] of OHNE_BELEG) {
  for (const [name, antwort, grund] of GRAFANA_AUSFALL) {
    test(`Stresslauf: faellt Grafana ${wann} aus (${name}), bleibt die Kurve erhalten, und der Lauf ist rot wegen ${grund} statt Hermes die Schuld zu geben`, async () => {
      const welt = aufbau({ ergebnisJeStufe });
      const lauf = await laufeOhneAbbruch(mitAusfall(welt, faelltAus, antwort));
      assert.deepEqual(raten(welt.stand), erwarteteRaten);
      assert.equal(lauf.kurve.length, erwarteteRaten.length);
      assert.equal(lauf.erholung.erholt, false, "erholt steht nur da, wenn es belegt ist");
      assert.ok(lauf.erholung.gruende.length > 0);
      for (const eines of lauf.erholung.gruende) assert.ok(eines.includes(grund), `der Grund nennt den Ausfall der Messung, war: ${eines}`);
      const { code, zusammenfassung } = melde(lauf);
      assert.deepEqual([lauf.urteil.gruen, code], [false, 1]);
      assert.ok(zeileMit(zusammenfassung, "Erholt: nein").includes(grund), zusammenfassung);
    });
  }
}

const GEHEIME_MELDUNG = `GET ${UMGEBUNG.STAGING_METRIK_URL}/api/v1/query authorization: Bearer ${UMGEBUNG.STAGING_METRIK_TOKEN}`;
const FEHLERCODES = [
  ["die Verbindung mit ENETUNREACH scheitert", () => new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ENETUNREACH" }) }), "ENETUNREACH"],
  ["die Zeit ablaeuft", () => new DOMException("The operation was aborted due to timeout", "TimeoutError"), "TimeoutError"],
  ["der Fehler keinen Code hat", () => new Error("netz"), "Error"],
  [
    "der Server weg ist und der Fehler selbst Adresse, Kopfzeile und Schluessel enthaelt",
    () => new TypeError(GEHEIME_MELDUNG, { cause: Object.assign(new Error(GEHEIME_MELDUNG), { code: "ENETUNREACH" }) }),
    "ENETUNREACH",
  ],
];

for (const [name, fehler, code] of FEHLERCODES) {
  test(`Stresslauf: scheitert die Messwert-Abfrage, weil ${name}, nennt der Abbruch nur Grund und Fehlercode ${code}`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
    const abfrage = async (url, kopf) => (new URL(url).origin === UMGEBUNG.STAGING_METRIK_URL ? Promise.reject(fehler()) : optionen.abfrage(url, kopf));
    await assert.rejects(fuehreMitRenderAus({ ...optionen, abfrage }), ({ message }) => {
      assert.match(message, new RegExp(`^Staging-Lastlauf abgebrochen: metrik_nicht_erreichbar\\b.*\\b${code}\\b`));
      for (const geheim of [UMGEBUNG.STAGING_METRIK_URL, "authorization", UMGEBUNG.STAGING_METRIK_TOKEN]) assert.ok(!message.includes(geheim), `${geheim} steht in: ${message}`);
      return true;
    });
  });
}

for (const [name, fehler, code] of FEHLERCODES) {
  test(`Stresslauf: scheitert die Messwert-Abfrage waehrend des Laufs, weil ${name}, steht der Fehlercode ${code} im Ergebnis, aber weder Adresse noch Token`, async () => {
    const welt = aufbau({});
    const lauf = await laufeOhneAbbruch(mitAusfall(welt, (gefahren) => gefahren.length > 0, () => Promise.reject(fehler())));
    assert.match(fehlenderWert(lauf.ergebnis, "eventloopP99Ms"), new RegExp(`^metrik_nicht_erreichbar\\b.*\\b${code}\\b`));
    const { zeilen, dateien } = melde(lauf);
    const ausgabe = [...zeilen, ...Object.values(dateien)].join("\n");
    for (const geheim of [UMGEBUNG.STAGING_METRIK_URL, "authorization", UMGEBUNG.STAGING_METRIK_TOKEN]) assert.ok(!ausgabe.includes(geheim), `${geheim} steht in der Ausgabe`);
  });
}

for (const adresse of ["https://hermes.sundartha.com", "https://vodafone-agent.onrender.com", "http://127.0.0.1:3999"]) {
  test(`SG-30 A8 Art stress bricht gegen ${adresse} vor dem ersten Request ab`, async () => {
    const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
    await assert.rejects(fuehreMitRenderAus({ ...optionen, adresse }), /Lastlauf abgebrochen: ziel_nicht_erlaubt/);
    assert.deepEqual(stand.urls, []);
    assert.deepEqual(stand.vorabFragen, []);
    assert.deepEqual(stand.k6, []);
  });
}
