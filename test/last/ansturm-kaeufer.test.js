import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import * as arten from "../../scripts/last/arten.mjs";
import { hermesEinstellungen } from "../../scripts/last/nachbau-einstellungen.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { FASSUNG, jsonAntwort, KASSE, KASSE_BEREIT, KASSE_BEZAHLEN, KASSE_OEFFNEN, KASSE_RUECKKEHR, KAUF, KAUF_COOKIE } from "./kasse-attrappe.mjs";
import { fuehreMitRenderAus } from "./staging-lauf.js";
import { UMGEBUNG } from "./staging-zugaenge.js";

const HERMES = "http://hermes.example.invalid";
const ERSATZ = "http://ersatz.example.invalid";
const ZUSTAND = "/api/self-service/state";
const LAST_BEGINN = 1_800_000_000_000;
const MS_JE_SEKUNDE = 1000;
const MS_JE_MINUTE = 60_000;
const TAUSEND_KAEUFER = 1000;
const HTTP_WEITERLEITUNG = 302;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERFUEGBAR = 503;

const uhr = { vergangenMs: 0 };
const vergangenMin = () => uhr.vergangenMs / MS_JE_MINUTE;
const exec = {
  scenario: { name: "kaeufer", iterationInTest: 0, startTime: LAST_BEGINN },
  vu: { idInTest: 1, iterationInScenario: 0 },
  instance: {
    get currentTestRunDuration() {
      return uhr.vergangenMs;
    },
  },
};
globalThis.__k6 = { antwort: null, zaehler: [], exec };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
globalThis.open = () =>
  JSON.stringify({ art: "ansturm", kundenweg: true, kaeufer: TAUSEND_KAEUFER, ziele: [HERMES], ersatz: ERSATZ, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: "1800000000000-0" });
register("./k6-module-attrappe.mjs", import.meta.url);
const ladeTreiber = () => import("../../scripts/last/ablaeufe.js");

for (const [nummer, kaeufer, sekunden] of [
  [0, 1000, 0],
  [500, 1000, 30],
  [999, 1000, 59.94],
  [1, 3, 20],
]) {
  test(`Von ${kaeufer} Käufern startet der mit der Nummer ${nummer} nach ${sekunden} Sekunden`, () => {
    assert.equal(arten.startNachS(nummer, kaeufer), sekunden);
  });
}

for (const [nummer, adresse] of [
  [0, "198.18.0.0"],
  [255, "198.18.0.255"],
  [256, "198.18.1.0"],
  [4999, "198.18.19.135"],
]) {
  test(`Der Käufer mit der Nummer ${nummer} kauft von der Adresse ${adresse}`, () => {
    assert.equal(arten.absenderAdresse(nummer), adresse);
  });
}

test("Im Ansturm mit 1.000 Käufern kauft jeder von 1.000 virtuellen Nutzern genau einmal, k6 lässt ihnen dafür 62 Minuten, und sonst läuft nichts", async () => {
  const { options } = await ladeTreiber();
  assert.deepEqual(Object.keys(options.scenarios), ["kaeufer"]);
  const { executor, vus, iterations, maxDuration } = options.scenarios.kaeufer;
  assert.deepEqual({ executor, vus, iterations, maxDuration }, { executor: "per-vu-iterations", vus: 1000, iterations: 1, maxDuration: "62m" });
});

test("Startet jemand den Ansturm gegen Staging, bricht der Lauf ab, bevor eine Anfrage hinausgeht", async () => {
  const anfragen = [];
  const abfrage = async (url) => {
    anfragen.push(url);
    throw new Error(`unerwartete Anfrage an ${url}`);
  };
  await assert.rejects(fuehreMitRenderAus({ umgebung: { ...UMGEBUNG, ART: "ansturm" }, abfrage, k6Befehl: ["k6"] }), /Staging-Lastlauf abgebrochen: art_unbekannt/);
  assert.deepEqual(anfragen, []);
});

const EINSTELLUNGEN = Object.freeze({ hermes: "http://127.0.0.1:3999", ersatz: ERSATZ, telnyxSchluessel: "schluessel" });

for (const [fall, auswahl, bremse] of [
  ["Mit den Bremsen der Produktion gelten im Nachbau die Standardwerte von Hermes", { bremsenWieProduktion: true }, undefined],
  ["Ohne diese Auswahl lässt der Nachbau wie bisher eine Million Anfragen je Minute zu", {}, "1000000"],
]) {
  test(fall, () => {
    const { RATE_LIMIT_PER_MIN, LOGIN_RATE_LIMIT_PER_MIN } = hermesEinstellungen({ ...EINSTELLUNGEN, ...auswahl });
    assert.deepEqual({ RATE_LIMIT_PER_MIN, LOGIN_RATE_LIMIT_PER_MIN }, { RATE_LIMIT_PER_MIN: bremse, LOGIN_RATE_LIMIT_PER_MIN: bremse });
  });
}

const alsCookie = (name, value) => ({ [name]: [{ name, value }] });

function kaufwege(zustand) {
  const kaeufer = { email: undefined };
  return {
    [`${HERMES}${KASSE_OEFFNEN}`]: () => ({ ...jsonAntwort({ kasse: KASSE, zustimmung: { fassung: FASSUNG } }), cookies: alsCookie(KAUF_COOKIE, KAUF) }),
    [`${HERMES}${KASSE_BEREIT}`]: () => jsonAntwort({ bereit: true }),
    [`${ERSATZ}${KASSE_BEZAHLEN}`]: (koerper) => {
      kaeufer.email = JSON.parse(koerper).email;
      return jsonAntwort({ id: KASSE, status: "complete" });
    },
    [`${HERMES}${KASSE_RUECKKEHR}`]: () => ({ ...jsonAntwort({}, HTTP_WEITERLEITUNG), headers: { Location: "/app?sub=ok" }, cookies: alsCookie("__Host-session", "sitzung") }),
    [`${HERMES}${ZUSTAND}`]: () => zustand(kaeufer.email),
  };
}

async function fahreKaeufer(t, { nummer = 0, zustand }) {
  uhr.vergangenMs = 0;
  t.mock.timers.enable({ apis: ["Date"], now: LAST_BEGINN });
  t.mock.method(console, "error", () => undefined);
  t.mock.method(console, "log", () => undefined);
  const wege = kaufwege(zustand);
  const ersteAnfrage = { nachS: null, absender: null };
  const k6 = globalThis.__k6;
  k6.zaehler = [];
  exec.scenario.iterationInTest = nummer;
  exec.vu.idInTest = nummer + 1;
  k6.schlafe = (sekunden) => {
    uhr.vergangenMs += sekunden * MS_JE_SEKUNDE;
    t.mock.timers.setTime(LAST_BEGINN + uhr.vergangenMs);
  };
  k6.antwort = (...anfrage) => {
    const [, adresse, koerper, { headers }] = anfrage;
    ersteAnfrage.nachS ??= uhr.vergangenMs / MS_JE_SEKUNDE;
    ersteAnfrage.absender ??= headers["X-Forwarded-For"];
    const weg = wege[adresse.split("?")[0]];
    assert.ok(weg, `der Käufer ruft nur den Kaufweg auf, nicht ${adresse}`);
    return weg(koerper);
  };
  const { options, ...ablaeufe } = await ladeTreiber();
  const { kaeufer } = options.scenarios;
  assert.ok(kaeufer, `der Lasttreiber hat das Szenario kaeufer, hat aber ${Object.keys(options.scenarios).join(", ")}`);
  ablaeufe[kaeufer.exec]();
  const fehler = k6.zaehler.filter(([name]) => name === "ablauf_fehler").length;
  return { ersteAnfrage, fehler, dauerMin: vergangenMin() };
}

const konto = (accountEmail, nummerDa) => jsonAntwort({ accountEmail, agent: nummerDa ? { numberStatus: "active", number: "+12025550123" } : { numberStatus: "pending", number: null } });

test("Der 501. von 1.000 Käufern schickt seine erste Anfrage nach 30 Sekunden und von seiner eigenen Adresse", async (t) => {
  const { ersteAnfrage } = await fahreKaeufer(t, { nummer: 500, zustand: (email) => konto(email, true) });
  assert.deepEqual(ersteAnfrage, { nachS: 30, absender: "198.18.1.244" });
});

for (const [fall, zustand] of [
  ["öffnet sich das Konto nach dem Bezahlen nie", () => jsonAntwort({}, HTTP_NICHT_ANGEMELDET)],
  ["landet er im Konto eines anderen", () => konto("jemand.anderes@last.invalid", true)],
]) {
  test(`Der Käufer gilt als gescheitert und gibt nach 60 Sekunden auf, ${fall}`, async (t) => {
    const { fehler, dauerMin } = await fahreKaeufer(t, { zustand });
    assert.equal(fehler, 1, "der Lasttreiber meldet einen Fehler");
    assert.ok(dauerMin > 0.9 && dauerMin <= 1, `er fragt eine Minute lang alle 4 Sekunden, aufgegeben nach ${dauerMin} Minuten`);
  });
}

test("Öffnet sich das Konto erst 12 Sekunden nach dem Bezahlen, ist der Käufer angekommen", async (t) => {
  const { fehler } = await fahreKaeufer(t, { zustand: (email) => (vergangenMin() < 0.2 ? jsonAntwort({}, HTTP_NICHT_ANGEMELDET) : konto(email, true)) });
  assert.equal(fehler, 0);
});

const NUMMER_NACH_MIN = 20;
const HOECHSTE_PAUSE_MIN = 0.5;

for (const [fall, antwort] of [
  ["Hermes antwortet durchgehend", (email) => konto(email, false)],
  ["Hermes weist die Abfragen bis dahin mit 429 ab", (email) => (vergangenMin() < 1 ? konto(email, false) : jsonAntwort({}, HTTP_ZU_VIELE))],
  ["Hermes antwortet bis dahin mit 503", (email) => (vergangenMin() < 1 ? konto(email, false) : jsonAntwort({}, HTTP_NICHT_VERFUEGBAR))],
]) {
  test(`Ein angekommener Käufer wartet weiter auf seine Rufnummer, die erst nach 20 Minuten da ist: ${fall}`, async (t) => {
    const { dauerMin } = await fahreKaeufer(t, { zustand: (email) => (vergangenMin() < NUMMER_NACH_MIN ? antwort(email) : konto(email, true)) });
    assert.ok(dauerMin >= NUMMER_NACH_MIN && dauerMin <= NUMMER_NACH_MIN + HOECHSTE_PAUSE_MIN, `er bemerkt die Nummer höchstens 30 Sekunden später, fertig war er nach ${dauerMin} Minuten`);
  });
}

test("Bekommt ein angekommener Käufer keine Rufnummer, hört er 60 Minuten nach Beginn der Last auf zu fragen", async (t) => {
  const { dauerMin } = await fahreKaeufer(t, { nummer: 500, zustand: (email) => konto(email, false) });
  assert.ok(dauerMin > 59 && dauerMin <= 60, `aufgehört nach ${dauerMin} Minuten`);
});
