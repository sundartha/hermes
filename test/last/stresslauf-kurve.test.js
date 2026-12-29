import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import { ersterEngpass, GRENZEN } from "../../scripts/last/engpass.mjs";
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
const PUNKT = Object.freeze({
  anrufeJeMinute: 20,
  fehlerquoteProzent: 0.1,
  httpP95Ms: 200,
  eventloopP99Ms: 20,
  dbPoolWartend: 0,
  warteschlangeAlterS: 1,
});
const punkt = (aenderung = {}) => ({ ...PUNKT, ...aenderung });

const ENGPASS_FAELLE = [
  ["Kurve leer", [], {}, undefined],
  ["keine Grenze gerissen", [punkt(), punkt({ anrufeJeMinute: 30 })], {}, undefined],
  ["Fehlerquote genau 0,5 reisst", [punkt(), punkt({ anrufeJeMinute: 30, fehlerquoteProzent: 0.5 })], {}, { stufe: 30, groesse: "fehlerquote", wert: 0.5, grenze: 0.5 }],
  ["Fehlerquote knapp darunter haelt", [punkt({ fehlerquoteProzent: 0.49 })], {}, undefined],
  ["http p95 genau 1000 haelt", [punkt({ httpP95Ms: 1000 })], {}, undefined],
  ["http p95 1001 reisst", [punkt(), punkt({ anrufeJeMinute: 30, httpP95Ms: 1001 })], {}, { stufe: 30, groesse: "http_p95", wert: 1001, grenze: 1000 }],
  ["Eventloop p99 200 haelt", [punkt({ eventloopP99Ms: 200 })], {}, undefined],
  ["Eventloop p99 201 reisst", [punkt({ eventloopP99Ms: 201 })], {}, { stufe: 20, groesse: "eventloop_p99", wert: 201, grenze: 200 }],
  ["ein wartender Pool-Zugriff reisst", [punkt({ dbPoolWartend: 1 })], {}, { stufe: 20, groesse: "db_pool_wartend", wert: 1, grenze: 0 }],
  ["Warteschlangenalter 120 s haelt", [punkt({ warteschlangeAlterS: 120 })], {}, undefined],
  ["Warteschlangenalter 121 s reisst", [punkt({ warteschlangeAlterS: 121 })], {}, { stufe: 20, groesse: "warteschlangenalter", wert: 121, grenze: 120 }],
  [
    "zwei Groessen in derselben Stufe: feste Reihenfolge, die erste zaehlt",
    [punkt(), punkt({ anrufeJeMinute: 30, dbPoolWartend: 2, eventloopP99Ms: 500 })],
    {},
    { stufe: 30, groesse: "eventloop_p99", wert: 500, grenze: 200 },
  ],
  [
    "fruehere Stufe gewinnt vor spaeterer Groesse",
    [punkt({ anrufeJeMinute: 20, dbPoolWartend: 1 }), punkt({ anrufeJeMinute: 30, fehlerquoteProzent: 2 })],
    {},
    { stufe: 20, groesse: "db_pool_wartend", wert: 1, grenze: 0 },
  ],
  ["fehlender Messwert reisst", [punkt({ eventloopP99Ms: null })], {}, { stufe: 20, groesse: "eventloop_p99", wert: null, grenze: 200 }],
  ["Messwert NaN reisst", [punkt({ httpP95Ms: Number.NaN })], {}, { stufe: 20, groesse: "http_p95", wert: null, grenze: 1000 }],
];

for (const [name, kurve, , erwartet] of ENGPASS_FAELLE) {
  test(`A7 ersterEngpass: ${name}`, () => {
    assert.deepEqual(ersterEngpass(kurve, GRENZEN), erwartet);
  });
}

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
const istErholung = (stufe, nummer) => stufe === STUFEN_JE_MINUTE[0] && nummer > 0;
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
      const wert = messwert(frage, metrik(stand.k6[nummer].rate, nummer));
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
    const werte = ergebnisJeStufe(konfiguration.rate, stand.k6.length - 1);
    return konfiguration.belege ? { ...werte, anrufe: [] } : werte;
  };
  return { stand, optionen: { umgebung: UMGEBUNG, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, k6Befehl: ["k6"], jetztMs: () => uhr.ms, kerne: RUHENDER_RECHNER } };
}

const PLACE_CALL_BUDGET_MS = 4680;
const APP_LOGIN_BUDGET_MS = 1500;
const ergebnis = ({ fehler = 0.1, p95 = 200, statusP95 = 100, wartezeit = 3, verloren = 0 } = {}) => ({
  fehlerquoteProzent: fehler,
  verloreneAnrufe: verloren,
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
  assert.equal(lauf.engpass, undefined);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("A5 Stufen: jede Stufe hat eine eigene Aufrufkennung, auch bei gleicher Uhr, damit keine E-Mail in zwei Stufen vorkommt", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: () => ergebnis() });
  await laufeOhneAbbruch(optionen);
  const kennungen = stand.k6.map((konfig) => konfig.aufrufkennung);
  assert.ok(kennungen.every((kennung) => typeof kennung === "string" && kennung.includes(String(JETZT_MS))), `Aufrufkennungen aus der Uhr, waren ${kennungen.join(", ")}`);
  assert.equal(new Set(kennungen).size, GEFAHRENE_STUFEN.length, `jede Stufe hat eine andere Aufrufkennung, waren ${kennungen.join(", ")}`);
});

test("A5 Stufen: reisst bei 40 eine Grenze, faehrt der Lauf noch 50 als Ueberlast und dann 5", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: (stufe) => ergebnis({ fehler: stufe >= 40 ? 0.7 : 0.1 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 40, 50, 5]);
  assert.equal(lauf.kurve.length, 7);
  assert.deepEqual(lauf.engpass, { stufe: 40, groesse: "fehlerquote", wert: 0.7, grenze: 0.5 });
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
});

test("A5 Stufen: eine gerissene Lauf-Schwelle ohne Kurvengroesse beendet den Anstieg ebenfalls", async () => {
  const { stand, optionen } = aufbau({
    ergebnisJeStufe: (stufe) => ({ ...ergebnis(), verloreneAnrufe: stufe >= 40 ? 1 : 0 }),
  });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 40, 50, 5]);
  assert.equal(lauf.engpass, undefined);
  assert.deepEqual(lauf.kurve[4].schwellen, ["verlorene_anrufe"]);
  assert.deepEqual(lauf.kurve[0].schwellen, []);
});

test("A5 Urteil: reisst schon Stufe 5, ist der Lauf rot, auch wenn Hermes sich nach der Ueberlast mit 10 erholt", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: (stufe, nummer) => ergebnis({ fehler: nummer === 0 ? 1 : 0.1 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 5]);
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

const ERSTER_RISS = [
  ["die Fehlerquote bei 30", { ergebnisJeStufe: (stufe) => ergebnis({ fehler: stufe >= 30 ? 0.7 : 0.1 }) }, [5, 10, 20, 30, 40, 5], 20, 30],
  ["ein wartender Datenbankzugriff bei 30", { metrik: (stufe) => ({ ...RUHIG, pool: stufe === 30 ? 1 : 0 }) }, [5, 10, 20, 30, 40, 5], 20, 30],
  ["ein verlorener Anruf bei 30", { ergebnisJeStufe: (stufe) => ergebnis({ verloren: stufe === 30 ? 1 : 0 }) }, [5, 10, 20, 30, 40, 5], 20, undefined],
  ["die Fehlerquote erst bei 100", { ergebnisJeStufe: (stufe) => ergebnis({ fehler: stufe === 100 ? 0.7 : 0.1 }) }, GEFAHRENE_STUFEN, 90, 100],
  ["nichts", {}, GEFAHRENE_STUFEN, 100, undefined],
];

for (const [name, werte, erwarteteRaten, hoechste, engpassStufe] of ERSTER_RISS) {
  test(`Stresslauf: reisst ${name}, folgen Ueberlast und Erholung, und ${hoechste} ist die hoechste Stufe ohne Engpass`, async () => {
    const { stand, optionen } = aufbau(werte);
    const lauf = await laufeOhneAbbruch(optionen);
    assert.deepEqual(raten(stand), erwarteteRaten);
    assert.equal(lauf.hoechsteStufeOhneEngpass, hoechste);
    assert.equal(lauf.engpass?.stufe, engpassStufe);
    assert.deepEqual(lauf.erholung, ERHOLT);
    const { code, zeilen, zusammenfassung } = melde(lauf);
    assert.equal(code, 0);
    assert.equal(JSON.parse(zeilen[0]).hoechsteStufeOhneEngpass, hoechste);
    assert.match(zusammenfassung, new RegExp(`^.*höchste Stufe ohne Engpass: ${hoechste}\\b`, "im"));
  });
}

test("Stresslauf: reisst erst die Wiederholung von 100, gibt es keinen Engpass, und nur der Kurvenpunkt der Ueberlaststufe zeigt den Riss", async () => {
  const wiederholung = STUFEN_JE_MINUTE.length;
  const { optionen } = aufbau({ metrik: (stufe, nummer) => ({ ...RUHIG, pool: nummer === wiederholung ? 4 : 0 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.equal(lauf.engpass, undefined);
  assert.equal(lauf.hoechsteStufeOhneEngpass, 100);
  assert.deepEqual(lauf.kurve.map((eintrag) => eintrag.dbPoolWartend), [...STUFEN_JE_MINUTE.map(() => 0), 4, 0]);
  const { code, zusammenfassung } = melde(lauf);
  assert.equal(code, 0);
  assert.match(zusammenfassung, /Kein Engpass bis 100 Anrufe je Minute/);
});

const MIT_RISS_BEI_30 = Object.freeze([5, 10, 20, 30, 40, 5]);
const reisstBei30 = (inErholung = {}, inUeberlast = {}) => (stufe, nummer) => {
  if (istErholung(stufe, nummer)) return ergebnis(inErholung);
  if (stufe === 40) return ergebnis(inUeberlast);
  return ergebnis({ fehler: stufe === 30 ? 0.7 : 0.1 });
};
const inErholung = (werte) => (stufe, nummer) => (istErholung(stufe, nummer) ? { ...RUHIG, ...werte } : RUHIG);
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
  const erwartet = { anrufeJeMinute: 40, fehlerquoteProzent: 12.5, verloreneAnrufe: 7 };
  assert.deepEqual(lauf.ueberlast, erwartet);
  assert.deepEqual(lauf.urteil, { gruen: true, gruende: [] });
  const { code, zeilen, zusammenfassung } = melde(lauf);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(zeilen[0]).ueberlast, erwartet);
  const zeile = zeileMit(zusammenfassung, "Überlast");
  for (const wert of [/\b40\b/, /\b12[.,]5\b/, /\b7\b/]) assert.match(zeile, wert);
});

test("Stresslauf: startet in der Ueberlast kein Anruf, sind ihre Werte nicht messbar statt 0", async () => {
  const ohneAnruf = { ...ergebnis(), fehlerquoteProzent: undefined, verloreneAnrufe: undefined };
  const { optionen } = aufbau({ ergebnisJeStufe: (stufe, nummer) => (stufe === 40 ? ohneAnruf : reisstBei30()(stufe, nummer)) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(lauf.ueberlast, { anrufeJeMinute: 40, fehlerquoteProzent: null, verloreneAnrufe: null });
  assert.match(zeileMit(melde(lauf).zusammenfassung, "Überlast"), /nicht messbar/);
});

const OHNE_REIHE = Object.freeze({ eventloop: null, pool: null, alter: null });

test("Stresslauf: meldet Hermes in der Ueberlast keine Messwerte, laeuft der Test weiter und kann die Erholung noch feststellen", async () => {
  const { stand, optionen } = aufbau({ ergebnisJeStufe: reisstBei30(), metrik: (stufe) => (stufe === 40 ? OHNE_REIHE : RUHIG) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 40, 5]);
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
    [[5, undefined], [10, undefined], [20, undefined], [30, undefined], [40, "ueberlast"], [5, "erholung"]],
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
    ersatzCpuHoechstProzent: 20,
    schwellen: [],
  });
});

const mitRouten = (abweichend) => {
  const gemessen = { route_place_call: 3300, route_anruf_status: 100, route_anruf_ergebnis: 95, route_kontostand: 90, route_app_login: 80, ...abweichend };
  const budgets = { route_place_call: PLACE_CALL_BUDGET_MS, route_anruf_status: 500, route_anruf_ergebnis: 500, route_kontostand: 1000, route_app_login: APP_LOGIN_BUDGET_MS };
  return { ...ergebnis(), routen: Object.entries(budgets).map(([name, budgetMs]) => ({ name, budgetMs, istMs: gemessen[name] })) };
};

const ANTEIL_VON_HERMES = [
  ["place_call braucht 3300 ms, das ist die uebliche Wartezeit auf Sprachausgabe und Waehlen", {}, 100, undefined],
  ["place_call braucht 4680 ms, davon 1000 ms in Hermes", { route_place_call: 4680 }, 1000, undefined],
  ["place_call braucht 4681 ms, davon 1001 ms in Hermes", { route_place_call: 4681 }, 1001, 1001],
  ["der Login braucht 1500 ms, davon 1000 ms in Hermes", { route_app_login: 1500 }, 1000, undefined],
  ["der Login braucht 1501 ms, davon 1001 ms in Hermes", { route_app_login: 1501 }, 1001, 1001],
  ["der Kontostand wartet auf keinen Anbieter und braucht 1001 ms", { route_kontostand: 1001 }, 1001, 1001],
];

for (const [name, routen, httpP95Ms, engpassWert] of ANTEIL_VON_HERMES) {
  test(`Stresslauf: ${name}: ${engpassWert === undefined ? "kein Engpass" : "Engpass http_p95"}, die Kurve nennt ${httpP95Ms} ms`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: () => mitRouten(routen) });
    const lauf = await laufeOhneAbbruch(optionen);
    assert.deepEqual([...new Set(lauf.kurve.map((eintrag) => eintrag.httpP95Ms))], [httpP95Ms], "die Kurve zeigt den Anteil von Hermes ohne die nachgespielte Wartezeit der Anbieter");
    assert.deepEqual(lauf.engpass, engpassWert === undefined ? undefined : { stufe: 5, groesse: "http_p95", wert: engpassWert, grenze: 1000 });
  });
}

const ERSTE_STUFE = 0;
const UEBERLASTSTUFE = STUFEN_JE_MINUTE.length;
const ANTEIL_BEI_GET_CALL_RESULT = [
  ["in der Ueberlast 5000 ms, davon 4000 ms Warten auf das Sprachmodell", UEBERLASTSTUFE, 5000, 1000, undefined],
  ["in der Ueberlast 5001 ms, davon 4000 ms Warten auf das Sprachmodell", UEBERLASTSTUFE, 5001, 1001, undefined],
  ["im Anstieg 1000 ms, alles davon in Hermes", ERSTE_STUFE, 1000, 1000, undefined],
  ["im Anstieg 1001 ms, alles davon in Hermes", ERSTE_STUFE, 1001, 1001, { stufe: 5, groesse: "http_p95", wert: 1001, grenze: 1000 }],
];

for (const [name, langsameStufe, gemessenMs, httpP95Ms, engpass] of ANTEIL_BEI_GET_CALL_RESULT) {
  test(`Stresslauf: get_call_result braucht ${name}: die Kurve nennt ${httpP95Ms} ms`, async () => {
    const { optionen } = aufbau({ ergebnisJeStufe: (_stufe, nummer) => mitRouten(nummer === langsameStufe ? { route_anruf_ergebnis: gemessenMs } : {}) });
    const lauf = await laufeOhneAbbruch(optionen);
    assert.equal(lauf.kurve[langsameStufe].httpP95Ms, httpP95Ms);
    assert.deepEqual(lauf.engpass, engpass);
  });
}

test("Stresslauf: fehlt der Messwert von place_call, gilt das als Engpass und nicht als 0 ms", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: () => mitRouten({ route_place_call: undefined }) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(lauf.engpass, { stufe: 5, groesse: "http_p95", wert: null, grenze: 1000 });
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
    if (url === `${ERSATZ}/status` && !stand.imK6 && raten(stand).length === MIT_RISS_BEI_30.length) {
      await ruhe();
      gefragtBeiAntwort = stand.metrikUrls.filter(({ frage, nummer }) => istEndwert(frage) && nummer === MIT_RISS_BEI_30.length - 1).length;
    }
    return optionen.abfrage(url, anfrage);
  };
  await laufeOhneAbbruch({ ...optionen, abfrage });
  assert.equal(gefragtBeiAntwort, 2, "wartende Datenbankzugriffe und Warteschlangenalter sind gefragt, waehrend der Ersatz-Server noch nicht geantwortet hat");
});

test("A6 Ausgabe: Kurve als JSON-Artefakt, Engpass samt Stufe in der Zusammenfassung", async () => {
  const { optionen } = aufbau({ metrik: (stufe) => ({ ...RUHIG, pool: stufe === 30 ? 3 : 0 }) });
  const lauf = await laufeOhneAbbruch(optionen);
  const { code, dateien, zeilen, zusammenfassung } = melde(lauf);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(dateien["kurve.json"]), lauf.kurve);
  assert.match(zusammenfassung, /Erster Engpass: db_pool_wartend bei 30 Anrufen je Minute \(Wert 3, Grenze 0\)/);
  assert.equal(zeilen.length, 1);
});

test("A6 Ausgabe: ohne Engpass nennt die Zusammenfassung die hoechste gehaltene Stufe, die Kurve liegt unter dem Standardnamen", async () => {
  const { optionen } = aufbau({});
  const lauf = await laufeOhneAbbruch(optionen);
  const { dateien } = melde(lauf, { GITHUB_STEP_SUMMARY: "z.md" });
  assert.match(dateien["z.md"], /^## Kapazitätskurve\n\n/);
  assert.match(dateien["z.md"], /Kein Engpass bis 100 Anrufe je Minute/);
  assert.deepEqual(JSON.parse(dateien["kapazitaetskurve.json"]), lauf.kurve);
});

test("A6 Ausgabe: eine gerissene Lauf-Schwelle ohne Engpass steht mit Stufe in der Zusammenfassung", async () => {
  const { optionen } = aufbau({ ergebnisJeStufe: (stufe) => (stufe === 30 ? ergebnis({ verloren: 1, wartezeit: 121 }) : ergebnis()) });
  const { zusammenfassung } = melde(await laufeOhneAbbruch(optionen));
  assert.match(zusammenfassung, /Schwelle gerissen bei 30 Anrufen je Minute: verlorene_anrufe, wartezeit/);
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
  abfrage: async (url, anfrage) => (new URL(url).origin === UMGEBUNG.STAGING_METRIK_URL && faelltAus(raten(stand)) ? antwort() : optionen.abfrage(url, anfrage)),
});
const nurInStufe = (gesucht) => (gefahren) => gefahren.at(-1) === gesucht;
const serverwerte = ({ eventloopP99Ms, dbPoolWartend, warteschlangeAlterS }) => [eventloopP99Ms, dbPoolWartend, warteschlangeAlterS];
const OHNE_WERTE = [null, null, null];

function fehlenderWert({ ressourcen }, name) {
  const wert = ressourcen.server?.[name];
  return wert?.nichtGemessen ?? assert.fail(`ressourcen.server nennt, warum ${name} nicht gemessen ist, war: ${JSON.stringify(wert)}`);
}

function nenntFehlendenWert(zusammenfassung, { groesse, stufe, grund }) {
  const kurvenTeil = zusammenfassung.split("## Ressourcen")[0];
  assert.doesNotMatch(kurvenTeil, /Erster Engpass|\bnull\b/, "ein fehlender Messwert ist kein Engpass");
  const zeile = zeileMit(kurvenTeil, "nicht gemessen");
  for (const teil of [groesse, String(stufe), grund]) assert.ok(zeile.includes(teil), `${teil} steht in: ${zeile}`);
}

for (const [name, antwort, grund] of METRIK_FEHLER) {
  test(`Stresslauf: liefert Grafana nach Stufe 20 keine Messwerte (${name}), steigt die Last nicht weiter, der Lauf endet mit Urteil und nennt den fehlenden Wert statt eines Engpasses`, async () => {
    const welt = aufbau({});
    const lauf = await laufeOhneAbbruch(mitAusfall(welt, nurInStufe(20), antwort));
    assert.deepEqual(raten(welt.stand), [5, 10, 20, 30, 5]);
    assert.equal(lauf.hoechsteStufeOhneEngpass, 10);
    assert.deepEqual(lauf.kurve.map(serverwerte), [5, 10, 20, 30, 5].map((stufe) => (stufe === 20 ? OHNE_WERTE : [RUHIG.eventloop, RUHIG.pool, RUHIG.alter])));
    const { code, zusammenfassung } = melde(lauf);
    assert.deepEqual([lauf.urteil, code], [{ gruen: true, gruende: [] }, 0]);
    const nichtGemessen = fehlenderWert(lauf.kurve[2], "eventloopP99Ms");
    if (name !== "Antwort ohne Reihe") assert.ok(nichtGemessen.startsWith(grund), nichtGemessen);
    nenntFehlendenWert(zusammenfassung, { groesse: "eventloop_p99", stufe: 20, grund: nichtGemessen });
  });
}

test("Stresslauf: fehlen in Stufe 20 nur die wartenden Datenbankzugriffe, nennt die Zusammenfassung genau diese Groesse", async () => {
  const { stand, optionen } = aufbau({ metrik: (stufe) => (stufe === 20 ? { ...RUHIG, pool: null } : RUHIG) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 5]);
  assert.deepEqual(serverwerte(lauf.kurve[2]), [RUHIG.eventloop, null, RUHIG.alter]);
  nenntFehlendenWert(melde(lauf).zusammenfassung, { groesse: "db_pool_wartend", stufe: 20, grund: fehlenderWert(lauf.kurve[2], "dbPoolWartend") });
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
    assert.match(zeileMit(zusammenfassung.split("## Ressourcen")[0], schwelle), /\b20\b/, "die gerissene Schwelle steht mit ihrer Stufe da");
  });
}

test("Stresslauf: fehlt ein Messwert und reisst in derselben Stufe eine andere Groesse, nennt die Zusammenfassung die gemessene als Engpass", async () => {
  const { stand, optionen } = aufbau({ metrik: (stufe) => (stufe === 20 ? { ...RUHIG, eventloop: null, pool: 3 } : RUHIG) });
  const lauf = await laufeOhneAbbruch(optionen);
  assert.deepEqual(raten(stand), [5, 10, 20, 30, 5]);
  assert.match(melde(lauf).zusammenfassung, /Erster Engpass: db_pool_wartend bei 20 Anrufen je Minute \(Wert 3, Grenze 0\)/);
});

for (const [name, antwort] of GRAFANA_AUSFALL) {
  test(`Stresslauf: faellt Grafana nur nach der Ueberlaststufe aus (${name}), wird die Erholung trotzdem festgestellt`, async () => {
    const welt = aufbau({ ergebnisJeStufe: reisstBei30() });
    const lauf = await laufeOhneAbbruch(mitAusfall(welt, nurInStufe(40), antwort));
    assert.deepEqual(raten(welt.stand), MIT_RISS_BEI_30);
    assert.deepEqual(serverwerte(lauf.kurve.at(-2)), OHNE_WERTE);
    assert.deepEqual([lauf.erholung, melde(lauf).code], [ERHOLT, 0]);
  });
}

const OHNE_BELEG = [
  ["erst nach der Erholungsstufe", MIT_RISS_BEI_30, (gefahren) => gefahren.length === MIT_RISS_BEI_30.length, reisstBei30()],
  ["ab der ersten Stufe", [5, 10, 5], (gefahren) => gefahren.length > 0, () => ergebnis()],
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
