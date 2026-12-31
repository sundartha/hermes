import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import * as arten from "../../scripts/last/arten.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { STAGING_TAKTE } from "../../tools/deploy-weg/takt.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { artJobs, ladeLasttest } from "../helpers/lasttest-reihe.js";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { fuehreMitRenderAus } from "./staging-lauf.js";
import { statusAntwort } from "./staging-soll.js";
import { COMMIT, ERSATZ, messwertAntwort, METRIK_ADRESSE, UMGEBUNG } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const SEKUNDEN_JE = Object.freeze({ s: 1, m: 60, h: 3600 });
const ANRUF_FRIST_S = 90;
const ANRUF_FRIST_AUSFALL_S = 240;
const NUMMER_ABFRAGEN_HOECHSTENS = 90;
const NUMMER_ABFRAGE_TAKT_S = 4;
const KONTOSTAND_BUDGET_S = 1;
const UEBRIGE_ANFRAGEN_JE_KUNDE = 10;
const UEBRIGE_ANFRAGE_BUDGET_S = 1;
const LAUFENDES_EREIGNIS_WARTEN_S = 20;
const STRESS_RESERVE_MIN = 15;
const STRESS_NACHSCHAU_MIN = 5;
const AUSLAUF_MIN = 10;
const GITHUB_HOECHSTENS_MIN = 360;
const AUSLAUF_AUSFALL_MIN = 13;
const FRIST_RESERVE_MIN = 3;
const AUFRAEUMEN_NACHSCHAU_MIN = 45;
const EINSPIELEN_HOECHSTENS_MIN = 30;
const NORMALMODUS_HOECHSTENS_MIN = 25;
const AUSLIEFERN_HOECHSTENS_S = (2 * STAGING_TAKTE.schutzgrenzeMs) / 1000;
const GRUEN = {
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
};
const PRODUKTION = ["https://hermes.sundartha.com", "https://vodafone-agent.onrender.com", "http://127.0.0.1:3999"];

globalThis.__k6 = { antwort: null, zaehler: [], exec: { scenario: { name: "kunde", iterationInTest: 0 }, vu: { idInTest: 1, iterationInScenario: 0 } } };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
register("./k6-module-attrappe.mjs", import.meta.url);
const TREIBER = Object.freeze({
  ohne: () => import("../../scripts/last/ablaeufe.js?art=ohne"),
  kurz: () => import("../../scripts/last/ablaeufe.js?art=kurz"),
  last: () => import("../../scripts/last/ablaeufe.js?art=last"),
  spitze: () => import("../../scripts/last/ablaeufe.js?art=spitze"),
  dauer: () => import("../../scripts/last/ablaeufe.js?art=dauer"),
  stress: () => import("../../scripts/last/ablaeufe.js?art=stress"),
  ausfall: () => import("../../scripts/last/ablaeufe.js?art=ausfall"),
  aufraeumen: () => import("../../scripts/last/ablaeufe.js?art=aufraeumen"),
  grenzen: () => import("../../scripts/last/ablaeufe.js?art=grenzen"),
  skalieren: () => import("../../scripts/last/ablaeufe.js?art=skalieren"),
  vergleich: () => import("../../scripts/last/ablaeufe.js?art=vergleich"),
  schrumpfen: () => import("../../scripts/last/ablaeufe.js?art=schrumpfen"),
});
const STRESS_STUFEN = 13;
const SKALIER_STUFEN_HOECHSTENS = 8;
const HOECHSTE_RATE = Object.freeze({ stress: 100, skalieren: 200 });

function treiberFuer(art, { treiber = art ?? "ohne", ...abweichend } = {}) {
  globalThis.open = () => JSON.stringify({ art, kundenweg: true, ziele: [STAGING_ADRESSE], ersatz: ERSATZ, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: "1800000000000-0", rate: HOECHSTE_RATE[art], ...abweichend });
  return TREIBER[treiber]();
}

async function schrumpfSzenarien() {
  const { options } = await treiberFuer("skalieren", { treiber: "schrumpfen", rate: undefined, gleichzeitigeKunden: 68 });
  return options.scenarios;
}

async function kundenProfil(art) {
  const { options } = await treiberFuer(art);
  const profil = options.scenarios?.kunde;
  assert.ok(profil, `der Staging-Treiber hat fuer Art ${art} das Szenario kunde`);
  return profil;
}

function sekunden(dauer) {
  const teile = [...String(dauer).matchAll(/(\d+)([hms])/g)];
  assert.ok(teile.length > 0, `Dauer ${dauer} ist lesbar`);
  return teile.reduce((summe, [, zahl, einheit]) => summe + Number(zahl) * SEKUNDEN_JE[einheit], 0);
}

function kern(profil) {
  const gemeinsam = { executor: profil.executor, timeUnitS: sekunden(profil.timeUnit), preAllocatedVUs: profil.preAllocatedVUs, maxVUs: profil.maxVUs };
  if (profil.executor === "ramping-arrival-rate") {
    return { ...gemeinsam, startRate: profil.startRate, stufen: (profil.stages ?? []).map((stufe) => [sekunden(stufe.duration), stufe.target]) };
  }
  return { ...gemeinsam, rate: profil.rate, dauerS: sekunden(profil.duration) };
}

function aufbau(art) {
  const stand = { urls: [], k6: [] };
  const ersatz = baueErsatz();
  const abfrage = async (url, anfrage) => {
    stand.urls.push(url);
    const adresse = new URL(url);
    if (adresse.origin === ERSATZ) return ersatz.abfrage(url, anfrage);
    if (adresse.origin === METRIK_ADRESSE) return messwertAntwort();
    if (adresse.pathname === "/healthz") return new Response(JSON.stringify({ ok: true, commit: COMMIT }), { status: HTTP_OK });
    if (adresse.pathname === "/auth/login") return new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } });
    return statusAntwort({ art });
  };
  const fuehreAus = async (befehl, konfiguration) => {
    stand.k6.push(konfiguration);
    return GRUEN;
  };
  const umgebung = art === undefined ? UMGEBUNG : { ...UMGEBUNG, ART: art };
  return { stand, optionen: { umgebung, abfrage, oeffneDatenbank: gestellterBestand(), fuehreAus, k6Befehl: ["k6"] } };
}

async function laufeOhneAbbruch(optionen) {
  try {
    return await fuehreMitRenderAus(optionen);
  } catch (fehler) {
    return assert.fail(`der Staging-Lauf mit Ersatz-Werten startet k6, brach aber ab: ${fehler.message}`);
  }
}

const PROFILE = [
  ["kurz", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 10, maxVUs: 10, rate: 1, dauerS: 120 }],
  ["last", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 10, maxVUs: 32, rate: 4, dauerS: 1800 }],
  [
    "spitze",
    {
      executor: "ramping-arrival-rate",
      timeUnitS: 60,
      preAllocatedVUs: 30,
      maxVUs: 120,
      startRate: 4,
      stufen: [
        [300, 4],
        [60, 15],
        [180, 15],
        [60, 4],
        [300, 4],
      ],
    },
  ],
  ["dauer", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 10, maxVUs: 32, rate: 4, dauerS: 7200 }],
  ["ausfall", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 10, maxVUs: 32, rate: 4, dauerS: 2100 }],
  ["aufraeumen", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 30, maxVUs: 120, rate: 15, dauerS: 900 }],
  ["grenzen", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 10, maxVUs: 32, rate: 4, dauerS: 1800 }],
  ["skalieren", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 400, maxVUs: 1600, rate: 200, dauerS: 300 }],
  ["vergleich", { executor: "constant-arrival-rate", timeUnitS: 60, preAllocatedVUs: 60, maxVUs: 240, rate: 30, dauerS: 120 }],
];
const NUR_IM_NACHBAU = "vergleich";
const IM_WORKFLOW = PROFILE.filter(([art]) => art !== NUR_IM_NACHBAU);
const NUR_SCHWELLEN = IM_WORKFLOW.filter(([art]) => !["ausfall", "aufraeumen", "grenzen", "skalieren"].includes(art));
const ZUSAETZLICH = Object.freeze({ spitze: ["neukunden"], grenzen: ["grenze_gleichzeitig", "grenze_stunde", "grenze_ziel", "grenze_minuten"] });

for (const [art, profil] of PROFILE) {
  test(`A2-A4 Profil: Art ${art} gibt dem Szenario kunde eine feste Kundenrate je Minute im offenen Lastmodell`, async () => {
    const { options } = await treiberFuer(art);
    const { scenarios } = options;
    const erwartet = ["kunde", "web", "web_erster", ...(ZUSAETZLICH[art] ?? [])].sort();
    assert.deepEqual(Object.keys(scenarios).sort(), erwartet, "der Staging-Treiber hat Kunden, Web-Besuche, den ersten Web-Besuch, nur in spitze die Neukunden-Welle und nur in grenzen die Kunden ueber ihrer Grenze");
    assert.deepEqual(kern(scenarios.kunde), profil);
    assert.equal(typeof scenarios.kunde.exec, "string");
  });
}

test("A2-A4 Profil: ohne Art laeuft der Kurzlauf mit einem Kunden je Minute ueber 2 Minuten", async () => {
  assert.deepEqual(kern(await kundenProfil(undefined)), PROFILE[0][1]);
});

for (const [art] of NUR_SCHWELLEN.slice(1)) {
  test(`A2-A4 Lauf: Art ${art} gibt der Staging-Konfiguration die Art mit, Schwellen und Ziel bleiben`, async () => {
    const { stand, optionen } = aufbau(art);
    const ergebnis = await laufeOhneAbbruch(optionen);
    assert.deepEqual(ergebnis.urteil, { gruen: true, gruende: [] });
    assert.equal(stand.k6.length, 1);
    assert.equal(stand.k6[0].art, art);
    assert.equal(stand.k6[0].kundenweg, true);
    assert.deepEqual(stand.k6[0].ziele, [STAGING_ADRESSE]);
  });
}

for (const [name, art] of [["fehlt", undefined], ["leer", ""], ["kurz", "kurz"]]) {
  test(`A2-A4 Lauf: Art ${name} laeuft als Kurzlauf`, async () => {
    const { stand, optionen } = aufbau(art);
    await laufeOhneAbbruch(optionen);
    assert.equal(stand.k6[0].art, "kurz");
  });
}

for (const art of ["Stress", "Last", "last ", "__proto__", "constructor", "alle"]) {
  test(`A2-A4 Abbruch: unbekannte Art ${JSON.stringify(art)} bricht vor dem ersten Request ab`, async () => {
    const { stand, optionen } = aufbau(art);
    await assert.rejects(fuehreMitRenderAus(optionen), /Staging-Lastlauf abgebrochen: art_unbekannt/);
    assert.deepEqual(stand.urls, []);
    assert.deepEqual(stand.k6, []);
  });
}

for (const art of ["kurz", "last", "spitze", "dauer", "stress", "ausfall", "aufraeumen", "grenzen", "skalieren", "vergleich"]) {
  for (const adresse of PRODUKTION) {
    test(`SG-30 A8 Art ${art} bricht gegen ${adresse} vor dem ersten Request ab`, async () => {
      const { stand, optionen } = aufbau(art);
      await assert.rejects(fuehreMitRenderAus({ ...optionen, adresse }), /Lastlauf abgebrochen: ziel_nicht_erlaubt/);
      assert.deepEqual(stand.urls, []);
      assert.deepEqual(stand.k6, []);
    });
  }
}

const AUSLAEUFE = [...["kurz", "last", "spitze", "dauer", "stress", "aufraeumen", "grenzen", "skalieren", "vergleich"].map((art) => [art, AUSLAUF_MIN]), ["ausfall", AUSLAUF_AUSFALL_MIN]];

for (const [art, minuten] of AUSLAEUFE) {
  test(`A2 Profil: in Art ${art} hat das Szenario kunde einen Auslauf von ${minuten} Minuten`, async () => {
    const profil = await kundenProfil(art);
    assert.equal(sekunden(profil.gracefulStop), minuten * SEKUNDEN_JE.m, `gracefulStop ist ${minuten} Minuten, war ${profil.gracefulStop}`);
  });
}

function fristFuer(art) {
  const eintrag = artJobs(ladeLasttest()).find((kandidat) => kandidat.art === art);
  assert.ok(eintrag, `der Ablauf „Lasttest“ hat einen Job für ${art}`);
  return eintrag.job["timeout-minutes"];
}

async function noetigInDerReiheS(art) {
  const profil = await kundenProfil(art);
  const auslaufS = sekunden(profil.gracefulStop);
  if (art === "stress") return AUSLIEFERN_HOECHSTENS_S + STRESS_STUFEN * (sekunden(profil.duration) + auslaufS) + (STRESS_NACHSCHAU_MIN + STRESS_RESERVE_MIN) * SEKUNDEN_JE.m;
  if (art === "skalieren") {
    const { kunde: schrumpfen } = await schrumpfSzenarien();
    const schrumpfenS = lastdauerS(schrumpfen) + sekunden(schrumpfen.gracefulStop);
    return AUSLIEFERN_HOECHSTENS_S + SKALIER_STUFEN_HOECHSTENS * (sekunden(profil.duration) + auslaufS) + schrumpfenS + FRIST_RESERVE_MIN * SEKUNDEN_JE.m;
  }
  const stufen = profil.stages ?? [{ duration: profil.duration }];
  const nachschauMin = art === "aufraeumen" ? AUFRAEUMEN_NACHSCHAU_MIN : 0;
  const einspielenMin = art === "kurz" ? NORMALMODUS_HOECHSTENS_MIN + EINSPIELEN_HOECHSTENS_MIN : 0;
  return AUSLIEFERN_HOECHSTENS_S + stufen.reduce((summe, { duration }) => summe + sekunden(duration), 0) + auslaufS + (einspielenMin + nachschauMin + FRIST_RESERVE_MIN) * SEKUNDEN_JE.m;
}

for (const art of ["kurz", "last", "spitze", "stress", "dauer", "ausfall", "aufraeumen", "grenzen", "skalieren"]) {
  test(`Lasttest: die Frist des Jobs für ${art} reicht für Normalmodus und Einspielen des Bestands (beides nur kurz), Ausliefern, Last, Auslauf, Nachschau und Reserve und bleibt unter den 6 Stunden, die GitHub einem Job gibt`, async () => {
    const frist = fristFuer(art);
    const noetigS = await noetigInDerReiheS(art);
    assert.ok(frist * SEKUNDEN_JE.m >= noetigS, `Frist ${frist} min für ${noetigS} s`);
    assert.ok(frist < GITHUB_HOECHSTENS_MIN, `Frist ${frist} min`);
  });
}

const ANRUF_FRISTEN = [...["kurz", "last", "spitze", "dauer", "stress", "aufraeumen", "grenzen", "skalieren", "vergleich"].map((art) => [art, ANRUF_FRIST_S]), ["ausfall", ANRUF_FRIST_AUSFALL_S]];

for (const [art, anrufFristS] of ANRUF_FRISTEN) {
  test(`A2 Profil: in Art ${art} reicht der Auslauf eines Kunden fuer 90 Kontostand-Abfragen im Takt von 4 s mit je 1 s Antwortzeit, das Warten auf den Anruf, ein laufendes await_call_event und die uebrigen Anfragen`, async () => {
    const profil = await kundenProfil(art);
    const nummerS = NUMMER_ABFRAGEN_HOECHSTENS * (NUMMER_ABFRAGE_TAKT_S + KONTOSTAND_BUDGET_S);
    const uebrigeS = UEBRIGE_ANFRAGEN_JE_KUNDE * UEBRIGE_ANFRAGE_BUDGET_S;
    const noetigS = nummerS + anrufFristS + LAUFENDES_EREIGNIS_WARTEN_S + uebrigeS;
    assert.ok(sekunden(profil.gracefulStop) >= noetigS, `gracefulStop ${profil.gracefulStop} deckt ${noetigS} s fuer Nummernwarten, Anruf, letztes Warten auf ein Ereignis, Login, Abo und Token`);
  });
}

test("Schrumpfen: 68 Kunden kommen über 2 Minuten gestaffelt dazu und rufen dann 20 Minuten lang immer wieder an, ohne Web-Besuche daneben", async () => {
  const szenarien = await schrumpfSzenarien();
  assert.deepEqual(Object.keys(szenarien), ["kunde"]);
  const { executor, startVUs, stages, gracefulStop } = szenarien.kunde;
  assert.deepEqual(
    { executor, startVUs, stufen: stages?.map(({ duration, target }) => [sekunden(duration), target]), auslaufS: sekunden(gracefulStop) },
    { executor: "ramping-vus", startVUs: 0, stufen: [[120, 68], [1200, 68]], auslaufS: 600 },
  );
});

test("H2 Anteile: eine Stelle nennt 20 Prozent eingehend, 10 Prozent mit Rueckfrage, einen Web-Besuch je Kunde in 10 Minuten und 5 Prozent neue Kunden", () => {
  assert.deepEqual({ ...arten.ANTEILE }, { eingehendProzent: 20, rueckfrageProzent: 10, webBesucheJeKundeJe10Min: 1, neukundenProzent: 5 });
});

const ALLE_ARTEN = ["kurz", "last", "spitze", "dauer", "stress", "ausfall", "aufraeumen", "grenzen", "skalieren", "vergleich"];
const WEB_START_S = 60;
const NEUKUNDEN = 200;
const NEUKUNDEN_START_S = 300;
const GRENZ_KUNDEN = 3;
const GRENZ_START_S = 300;
const JE_ANRUF_S = ANRUF_FRIST_S + LAUFENDES_EREIGNIS_WARTEN_S;
const VORVERBRAUCH_S = 570;
const MINUTEN_PRUEFUNG_S = 300;
const ANRUFZEIT_JE_GRENZ_KUNDE_S = Object.freeze({
  grenze_gleichzeitig: 2 * JE_ANRUF_S,
  grenze_stunde: 6 * JE_ANRUF_S,
  grenze_ziel: 3 * JE_ANRUF_S,
  grenze_minuten: VORVERBRAUCH_S + MINUTEN_PRUEFUNG_S + 2 * LAUFENDES_EREIGNIS_WARTEN_S,
});
const PAUSEN_JE_GRENZ_KUNDE_S = 20;
const K6_HOECHSTDAUER_OHNE_ANGABE = "10m";

function lastdauerS(profil) {
  return profil.stages ? profil.stages.reduce((summe, stufe) => summe + sekunden(stufe.duration), 0) : sekunden(profil.duration);
}

function kundenBis(profil, bisS) {
  if (!profil.stages) return (profil.rate * Math.min(bisS, sekunden(profil.duration))) / SEKUNDEN_JE.m;
  let summe = 0;
  let beginnS = 0;
  let rate = profil.startRate;
  for (const stufe of profil.stages) {
    const dauerS = sekunden(stufe.duration);
    const teilS = Math.max(0, Math.min(bisS - beginnS, dauerS));
    const rateAmEnde = rate + ((stufe.target - rate) * teilS) / dauerS;
    summe += (((rate + rateAmEnde) / 2) * teilS) / SEKUNDEN_JE.m;
    beginnS += dauerS;
    rate = stufe.target;
  }
  return summe;
}

const hoechsteRate = (profil) => (profil.stages ? Math.max(profil.startRate, ...profil.stages.map((stufe) => stufe.target)) : profil.rate);

async function szenarienFuer(art) {
  const { options } = await treiberFuer(art);
  const { kunde, web, web_erster: webErster, neukunden } = options.scenarios ?? {};
  assert.ok(kunde && web && webErster, `Art ${art} hat die Szenarien kunde, web und web_erster, waren ${Object.keys(options.scenarios ?? {}).join(", ")}`);
  return { kunde, web, webErster, neukunden };
}

for (const art of ALLE_ARTEN) {
  test(`H2 Profil: in Art ${art} hat web eine eigene Ankunftsrate je 10 Minuten ab Minute 1 mit dem Auslauf von kunde`, async () => {
    const { kunde, web } = await szenarienFuer(art);
    assert.equal(web.executor, "ramping-arrival-rate");
    assert.equal(sekunden(web.timeUnit), 10 * SEKUNDEN_JE.m, "die Rate zaehlt Besuche je 10 Minuten");
    assert.equal(sekunden(web.startTime), WEB_START_S, "der erste Besuch kommt nach dem ersten Kunden");
    assert.equal(sekunden(web.gracefulStop), sekunden(kunde.gracefulStop), "web laeuft im selben Auslauf wie kunde aus");
    assert.ok(typeof web.exec === "string" && web.exec !== kunde.exec, "web hat eine eigene Funktion");
  });

  test(`H2 Profil: in Art ${art} steigt die Rate von web mit der Zahl der bis dahin angelegten Kunden, ein Besuch je Kunde in 10 Minuten`, async () => {
    const { kunde, web } = await szenarienFuer(art);
    const toleranz = Math.max(1, hoechsteRate(kunde));
    const ende = WEB_START_S + web.stages.reduce((summe, stufe) => summe + sekunden(stufe.duration), 0);
    assert.ok(ende <= lastdauerS(kunde), `web endet mit der Last der Kunden (${lastdauerS(kunde)} s), endete nach ${ende} s`);
    let beginnS = WEB_START_S;
    let vorher = web.startRate;
    for (const stufe of web.stages) {
      beginnS += sekunden(stufe.duration);
      const erwartet = kundenBis(kunde, beginnS) * arten.ANTEILE.webBesucheJeKundeJe10Min;
      assert.ok(stufe.target >= vorher, `die Rate von web faellt nie, ${vorher} vor ${stufe.target}`);
      assert.ok(Math.abs(stufe.target - erwartet) <= toleranz, `nach ${beginnS} s sind etwa ${erwartet} Kunden angelegt, web hat ${stufe.target} Besuche je 10 min`);
      vorher = stufe.target;
    }
    assert.ok(Math.abs(vorher - kundenBis(kunde, ende)) <= toleranz && vorher >= 1, `am Ende von web etwa ${kundenBis(kunde, ende)} Besuche je 10 min, war ${vorher}`);
  });

  test(`H2 Profil: in Art ${art} macht web_erster genau einen Besuch nach Minute 1 mit derselben Funktion wie web`, async () => {
    const { kunde, web, webErster } = await szenarienFuer(art);
    assert.deepEqual(
      { executor: webErster.executor, vus: webErster.vus, iterations: webErster.iterations, startS: sekunden(webErster.startTime), exec: webErster.exec },
      { executor: "shared-iterations", vus: 1, iterations: 1, startS: WEB_START_S, exec: web.exec },
    );
    assert.equal(sekunden(webErster.gracefulStop), sekunden(kunde.gracefulStop), "web_erster laeuft im selben Auslauf wie kunde aus");
  });
}

for (const art of ["kurz", "last", "dauer", "stress", "ausfall", "aufraeumen", "grenzen", "skalieren", "vergleich"]) {
  test(`H2 Profil: nur spitze hat die Neukunden-Welle, ${art} nicht`, async () => {
    const { neukunden } = await szenarienFuer(art);
    assert.equal(neukunden, undefined);
  });
}

test("H2 Profil: in spitze melden sich nach 5 Minuten 200 Neukunden zugleich an, je einmal, mit eigener Funktion und dem Auslauf von kunde", async () => {
  const { kunde, web, neukunden } = await szenarienFuer("spitze");
  assert.ok(neukunden, "spitze hat das Szenario neukunden");
  assert.deepEqual(
    { executor: neukunden.executor, vus: neukunden.vus, iterations: neukunden.iterations, startS: sekunden(neukunden.startTime) },
    { executor: "per-vu-iterations", vus: NEUKUNDEN, iterations: 1, startS: NEUKUNDEN_START_S },
  );
  assert.ok(typeof neukunden.exec === "string" && neukunden.exec !== kunde.exec && neukunden.exec !== web.exec, "neukunden hat eine eigene Funktion ohne Anruf");
  assert.equal(sekunden(neukunden.gracefulStop), sekunden(kunde.gracefulStop));
});

test("H2 Workflow: die Frist fuer spitze reicht auch fuer die Neukunden-Welle: Start nach 5 Minuten innerhalb der Last, Login, Abo und 90 Kontostand-Abfragen im Auslauf", async () => {
  const { kunde, neukunden } = await szenarienFuer("spitze");
  assert.ok(sekunden(neukunden.startTime) < lastdauerS(kunde), "neukunden startet innerhalb der Lastdauer von spitze");
  const neukundeS = NUMMER_ABFRAGEN_HOECHSTENS * (NUMMER_ABFRAGE_TAKT_S + KONTOSTAND_BUDGET_S) + UEBRIGE_ANFRAGEN_JE_KUNDE * UEBRIGE_ANFRAGE_BUDGET_S;
  const noetigS = sekunden(neukunden.startTime) + neukundeS + FRIST_RESERVE_MIN * SEKUNDEN_JE.m;
  assert.ok(noetigS <= lastdauerS(kunde) + sekunden(neukunden.gracefulStop) + FRIST_RESERVE_MIN * SEKUNDEN_JE.m);
  assert.ok(fristFuer("spitze") * SEKUNDEN_JE.m >= noetigS, `Frist ${fristFuer("spitze")} min fuer ${noetigS} s`);
});

for (const [szenario, anrufzeitS] of Object.entries(ANRUFZEIT_JE_GRENZ_KUNDE_S)) {
  test(`Profil grenzen: nach 5 Minuten gehen im Szenario ${szenario} 3 eigene Kunden je einmal ueber ihre Grenze`, async () => {
    const { options } = await treiberFuer("grenzen");
    const { [szenario]: grenze, ...andere } = options.scenarios;
    assert.ok(grenze, `grenzen hat das Szenario ${szenario}`);
    assert.deepEqual(
      { executor: grenze.executor, vus: grenze.vus, iterations: grenze.iterations, startS: sekunden(grenze.startTime) },
      { executor: "per-vu-iterations", vus: GRENZ_KUNDEN, iterations: 1, startS: GRENZ_START_S },
    );
    assert.ok(typeof grenze.exec === "string" && Object.values(andere).every(({ exec }) => exec !== grenze.exec), "die Kunden ueber dieser Grenze haben eine eigene Funktion");
  });

  test(`Profil grenzen: die Zeit eines Kunden in ${szenario} reicht fuer das Warten auf die Nummer und ${anrufzeitS} s Anrufe und passt in die Frist des Workflows`, async () => {
    const { options } = await treiberFuer("grenzen");
    const { [szenario]: grenze } = options.scenarios;
    assert.ok(grenze, `grenzen hat das Szenario ${szenario}`);
    const hoechstensS = sekunden(grenze.maxDuration ?? K6_HOECHSTDAUER_OHNE_ANGABE);
    const nummerS = NUMMER_ABFRAGEN_HOECHSTENS * (NUMMER_ABFRAGE_TAKT_S + KONTOSTAND_BUDGET_S);
    const anrufeS = anrufzeitS + PAUSEN_JE_GRENZ_KUNDE_S;
    const noetigS = nummerS + anrufeS + UEBRIGE_ANFRAGEN_JE_KUNDE * UEBRIGE_ANFRAGE_BUDGET_S;
    assert.ok(hoechstensS >= noetigS, `k6 startet den Auslauf des Kunden nach ${hoechstensS} s, noetig sind ${noetigS} s`);
    const endeS = sekunden(grenze.startTime) + hoechstensS + sekunden(grenze.gracefulStop) + FRIST_RESERVE_MIN * SEKUNDEN_JE.m;
    assert.ok(fristFuer("grenzen") * SEKUNDEN_JE.m >= endeS, `Frist ${fristFuer("grenzen")} min fuer ${endeS} s`);
  });
}
