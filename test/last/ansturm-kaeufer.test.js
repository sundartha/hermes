import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

import * as arten from "../../scripts/last/arten.mjs";
import * as belegzeilen from "../../scripts/last/ergebnis.js";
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
const HTTP_UNVERAENDERT = 304;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERFUEGBAR = 503;

const WEBSITE = Object.freeze({
  "/app/bezahlen": ["/_astro/gemeinsam.css", "/_astro/bezahlen.js", "/assets/schrift.woff2"],
  "/app": ["/_astro/gemeinsam.css", "/_astro/konto.js", "/assets/schrift.woff2", "/assets/fluegel.png", "/assets/caesar.webp"],
});
const BESTEHENDES_ABO = "/api/self-service/billing/subscription";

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
  JSON.stringify({ art: "ansturm", kundenweg: true, kaeufer: TAUSEND_KAEUFER, website: WEBSITE, ziele: [HERMES], ersatz: ERSATZ, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: "1800000000000-0" });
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

test("Ein Käufer lädt wie ein Browser höchstens 6 Dateien gleichzeitig von einem Server", async () => {
  const { options } = await ladeTreiber();
  assert.equal(options.batchPerHost, 6);
});

const alsCookie = (name, value) => ({ [name]: [{ name, value }] });

const dateiMit = (marke) => ({ kopf }) => {
  const unveraendert = kopf["If-None-Match"] === marke;
  return { ...jsonAntwort({}, unveraendert ? HTTP_UNVERAENDERT : 200), headers: { Etag: marke } };
};
const seitenUndDateien = [...new Set(Object.entries(WEBSITE).flatMap(([seite, dateien]) => [seite, ...dateien]))];

function kaufwege(zustand) {
  const kaeufer = { email: undefined };
  return {
    ...Object.fromEntries(seitenUndDateien.map((pfad) => [`${HERMES}${pfad}`, dateiMit(`"${pfad}"`)])),
    [`${HERMES}${BESTEHENDES_ABO}`]: () => jsonAntwort({}, HTTP_NICHT_ANGEMELDET),
    [`${HERMES}${KASSE_OEFFNEN}`]: () => ({ ...jsonAntwort({ kasse: KASSE, zustimmung: { fassung: FASSUNG } }), cookies: alsCookie(KAUF_COOKIE, KAUF) }),
    [`${HERMES}${KASSE_BEREIT}`]: () => jsonAntwort({ bereit: true }),
    [`${ERSATZ}${KASSE_BEZAHLEN}`]: ({ koerper }) => {
      kaeufer.email = JSON.parse(koerper).email;
      return jsonAntwort({ id: KASSE, status: "complete" });
    },
    [`${HERMES}${KASSE_RUECKKEHR}`]: () => ({ ...jsonAntwort({}, HTTP_WEITERLEITUNG), headers: { Location: "/app?sub=ok" }, cookies: alsCookie("__Host-session", "sitzung") }),
    [`${HERMES}${ZUSTAND}`]: () => zustand(kaeufer.email),
  };
}

class LaufZuEnde extends Error {}

const imRahmenVonK6 = (zeile) => `time="2027-01-15T08:00:00Z" level=info msg="${zeile}" source=console`;
const zeilenAus = (mitschnitt) => mitschnitt.mock.calls.map(({ arguments: [zeile] }) => String(zeile));

function fahreBisZumEnde(ablauf) {
  try {
    ablauf();
  } catch (fehler) {
    if (!(fehler instanceof LaufZuEnde)) throw fehler;
  }
}

async function fahreKaeufer(t, { nummer = 0, zustand, stoerung = {}, laufEndetNachMin = Infinity }) {
  uhr.vergangenMs = 0;
  t.mock.timers.enable({ apis: ["Date"], now: LAST_BEGINN });
  const fehlerausgabe = t.mock.method(console, "error", () => undefined);
  const ausgabe = t.mock.method(console, "log", () => undefined);
  const wege = { ...kaufwege(zustand), ...stoerung };
  const ersteAnfrage = { nachS: null, absender: null };
  const angefragt = [];
  const nachgefragt = [];
  const k6 = globalThis.__k6;
  k6.zaehler = [];
  exec.scenario.iterationInTest = nummer;
  exec.vu.idInTest = nummer + 1;
  k6.schlafe = (sekunden) => {
    uhr.vergangenMs += sekunden * MS_JE_SEKUNDE;
    t.mock.timers.setTime(LAST_BEGINN + uhr.vergangenMs);
    if (vergangenMin() >= laufEndetNachMin) throw new LaufZuEnde();
  };
  k6.antwort = (...anfrage) => {
    const [, adresse, koerper, { headers }] = anfrage;
    ersteAnfrage.nachS ??= uhr.vergangenMs / MS_JE_SEKUNDE;
    ersteAnfrage.absender ??= headers["X-Forwarded-For"];
    const ziel = adresse.split("?")[0].replace(/\/$/, "");
    const pfad = ziel.replace(HERMES, "").replace(ERSATZ, "");
    angefragt.push(pfad);
    if (headers["If-None-Match"] !== undefined) nachgefragt.push({ pfad, marke: headers["If-None-Match"] });
    const weg = wege[ziel];
    assert.ok(weg, `der Käufer ruft nur den Kaufweg auf, nicht ${adresse}`);
    return weg({ koerper, kopf: headers });
  };
  const { options, ...ablaeufe } = await ladeTreiber();
  const { kaeufer } = options.scenarios;
  assert.ok(kaeufer, `der Lasttreiber hat das Szenario kaeufer, hat aber ${Object.keys(options.scenarios).join(", ")}`);
  fahreBisZumEnde(ablaeufe[kaeufer.exec]);
  const fehler = k6.zaehler.filter(([name]) => name === "ablauf_fehler").length;
  const alleBelege = () => belegzeilen.leseKaeuferBelege(zeilenAus(ausgabe).map(imRahmenVonK6));
  const belege = () => alleBelege().map((beleg) => Object.fromEntries(Object.entries(beleg).filter(([feld]) => feld !== "fertigUm")));
  const fertigNachS = () => alleBelege().map(({ fertigUm }) => (fertigUm - LAST_BEGINN) / MS_JE_SEKUNDE);
  return { ersteAnfrage, angefragt, nachgefragt, fehler, fehlerzeilen: zeilenAus(fehlerausgabe), belege, fertigNachS, dauerMin: vergangenMin() };
}

const konto = (accountEmail, nummerDa) => jsonAntwort({ accountEmail, subscription: { zustand: "aktiv" }, agent: nummerDa ? { numberStatus: "active", number: "+12025550123" } : { numberStatus: "pending", number: null } });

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

test("Der Lasttreiber meldet je Käufer die Wartezeit ab dem Bezahlen und die Zeit bis zur Rufnummer ab Beginn der Last", async (t) => {
  const zustand = (email) => (uhr.vergangenMs < 42_000 ? jsonAntwort({}, HTTP_NICHT_ANGEMELDET) : konto(email, uhr.vergangenMs >= 98_000));
  const { belege } = await fahreKaeufer(t, { nummer: 500, zustand });
  assert.deepEqual(belege(), [{ kaeufer: 500, angekommen: true, wartezeitMs: 12_000, rufnummerNachMs: 98_000 }], "er bezahlt nach 30 Sekunden, ist nach 42 Sekunden im Konto und hat nach 98 Sekunden eine Nummer");
});

test("Endet der Lauf, während ein Käufer noch auf seine Rufnummer wartet, bleibt seine Ankunft gemeldet", async (t) => {
  const { belege } = await fahreKaeufer(t, { zustand: (email) => konto(email, false), laufEndetNachMin: 5 });
  assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: true, wartezeitMs: 0 }]);
});

test("Ein Käufer, dessen Konto sich nie öffnet, wird als nicht angekommen und ohne Wartezeit gemeldet", async (t) => {
  const { belege } = await fahreKaeufer(t, { zustand: () => jsonAntwort({}, HTTP_NICHT_ANGEMELDET) });
  assert.deepEqual(belege().map(({ kaeufer, angekommen, wartezeitMs }) => ({ kaeufer, angekommen, wartezeitMs })), [{ kaeufer: 0, angekommen: false, wartezeitMs: undefined }]);
});

function abschnitte(angefragt) {
  const kasse = angefragt.indexOf(KASSE_OEFFNEN);
  const rueckkehr = angefragt.indexOf(KASSE_RUECKKEHR);
  assert.ok(kasse > 0 && rueckkehr > kasse, `der Käufer öffnet die Website, dann die Kasse und kehrt zurück, war: ${angefragt.join(", ")}`);
  return { vorDerKasse: angefragt.slice(0, kasse), anDerKasse: angefragt.slice(kasse, rueckkehr + 1), nachDerRueckkehr: angefragt.slice(rueckkehr + 1) };
}

test("Ein Käufer beginnt auf der Bezahlseite und nicht auf der Startseite, die ein anderer Server ausliefert, öffnet nach dem Bezahlen sein Konto und lädt jede Datei unter /_astro/ nur einmal", async (t) => {
  const { angefragt } = await fahreKaeufer(t, { zustand: (email) => konto(email, true) });
  const { vorDerKasse, anDerKasse, nachDerRueckkehr } = abschnitte(angefragt);
  assert.deepEqual([...vorDerKasse].sort(), ["/_astro/bezahlen.js", "/_astro/gemeinsam.css", BESTEHENDES_ABO, "/app/bezahlen", "/assets/schrift.woff2"]);
  assert.deepEqual(anDerKasse, [KASSE_OEFFNEN, KASSE_BEREIT, KASSE_BEZAHLEN, KASSE_RUECKKEHR]);
  assert.deepEqual([...nachDerRueckkehr].sort(), ["/_astro/konto.js", ZUSTAND, "/app", "/assets/caesar.webp", "/assets/fluegel.png", "/assets/schrift.woff2"]);
});

test("Dateien außerhalb von /_astro/ fragt der Käufer wie ein Browser im Konto noch einmal nach, und „unverändert“ (HTTP 304) gilt als geladen", async (t) => {
  const { nachgefragt, belege } = await fahreKaeufer(t, { zustand: (email) => konto(email, true) });
  assert.deepEqual(nachgefragt, [{ pfad: "/assets/schrift.woff2", marke: '"/assets/schrift.woff2"' }], "die Schrift der Bezahlseite noch einmal im Konto, mit dem ETag der ersten Antwort");
  assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: true, wartezeitMs: 0, rufnummerNachMs: 0 }], "kein Ladevorgang gilt als gescheitert");
});

const nachSekunden = (t, sekunden, antwort) => () => {
  uhr.vergangenMs += sekunden * MS_JE_SEKUNDE;
  t.mock.timers.setTime(LAST_BEGINN + uhr.vergangenMs);
  return antwort;
};
const offenBisSekunde = (sekunde) => (email) => (uhr.vergangenMs < sekunde * MS_JE_SEKUNDE ? jsonAntwort({}, HTTP_VERBOTEN) : konto(email, true));

for (const [fall, langsam, zustand, sekunden] of [
  ["ein Bild des Kontos braucht 10 Sekunden, darauf wartet er nicht", "/assets/caesar.webp", offenBisSekunde(0), 0],
  ["ein Bild des Kontos braucht 10 Sekunden, und das Konto ist erst bei der zweiten Abfrage nach 4 Sekunden offen", "/assets/caesar.webp", offenBisSekunde(4), 4],
  ["ein Skript des Kontos braucht 10 Sekunden, vorher zeigt die Seite nichts", "/_astro/konto.js", offenBisSekunde(0), 10],
]) {
  test(`Nach dem Bezahlen sieht der Käufer Konto und Rufnummer nach ${sekunden} Sekunden: ${fall}`, async (t) => {
    const { belege } = await fahreKaeufer(t, { zustand, stoerung: { [`${HERMES}${langsam}`]: nachSekunden(t, 10, jsonAntwort({})) } });
    assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: true, wartezeitMs: sekunden * MS_JE_SEKUNDE, rufnummerNachMs: sekunden * MS_JE_SEKUNDE }]);
  });
}

const langsamesKonto = (t, sekunden) => (email) => nachSekunden(t, sekunden, konto(email, true))();
const RECHTZEITIG = { angekommen: true, wartezeitMs: 60_000, rufnummerNachMs: 60_000 };
const ZU_SPAET = { angekommen: false, schritt: "Konto", grund: "Zeitüberschreitung" };

for (const [fall, skriptSekunden, kontoSekunden, erwartet] of [
  ["Sieht der Käufer sein Konto genau 60 Sekunden nach dem Bezahlen, ist er angekommen", 0, 60, RECHTZEITIG],
  ["Sieht der Käufer sein Konto erst 61 Sekunden nach dem Bezahlen, ist er nicht angekommen", 0, 61, ZU_SPAET],
  ["Brauchen ein Skript des Kontos 31 und die Kontoabfrage 30 Sekunden, ist der Käufer nicht angekommen", 31, 30, ZU_SPAET],
  ["Braucht ein Skript des Kontos 90 Sekunden, ist der Käufer nicht angekommen, auch wenn sein Konto danach sofort antwortet", 90, 0, ZU_SPAET],
]) {
  test(fall, async (t) => {
    const stoerung = { [`${HERMES}/_astro/konto.js`]: nachSekunden(t, skriptSekunden, jsonAntwort({})) };
    const { belege } = await fahreKaeufer(t, { zustand: langsamesKonto(t, kontoSekunden), stoerung });
    assert.deepEqual(belege(), [{ kaeufer: 0, ...erwartet }]);
  });
}

for (const [bildSekunden, nummerNachS] of [
  [3, 4],
  [10, 10],
]) {
  test(`Der Käufer fragt 4 Sekunden nach der letzten Antwort wieder nach seiner Rufnummer, nur ein langsameres Bild hält ihn auf: Lädt ein Bild des Kontos ${bildSekunden} Sekunden, sieht er die nach 3 Sekunden vergebene Nummer nach ${nummerNachS} Sekunden`, async (t) => {
    const zustand = (email) => konto(email, uhr.vergangenMs >= 3 * MS_JE_SEKUNDE);
    const { belege } = await fahreKaeufer(t, { zustand, stoerung: { [`${HERMES}/assets/caesar.webp`]: nachSekunden(t, bildSekunden, jsonAntwort({})) } });
    assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: true, wartezeitMs: 0, rufnummerNachMs: nummerNachS * MS_JE_SEKUNDE }]);
  });
}

test("Nach der Rückkehr vom Bezahlen fragt der Käufer nur sein Konto ab und nie den Stand der Zahlung, auch wenn die Zahlung noch offen und das Konto gesperrt ist", async (t) => {
  const mitOffenerZahlung = { ...jsonAntwort({}, HTTP_WEITERLEITUNG), headers: { Location: "/app?sub=pending&tarif=starter" }, cookies: alsCookie("__Host-session", "sitzung") };
  const { angefragt } = await fahreKaeufer(t, { zustand: offenBisSekunde(4), stoerung: { [`${HERMES}${KASSE_RUECKKEHR}`]: () => mitOffenerZahlung } });
  assert.deepEqual(abschnitte(angefragt).nachDerRueckkehr.filter((pfad) => pfad.startsWith("/api/")), [ZUSTAND, ZUSTAND]);
});

const ohneAntwort = (fehlercode) => ({ status: 0, body: null, error_code: fehlercode, headers: {}, cookies: {}, timings: { duration: 60_000 } });
const FEHLT = jsonAntwort({}, 404);

for (const [fall, stoerung, gescheiterteLadevorgaenge] of [
  ["fehlt ein Bild des Kontos", { [`${HERMES}/assets/fluegel.png`]: () => FEHLT }, 1],
  ["fehlt eine Schrift, die Bezahlseite und Konto brauchen, und ein Bild des Kontos kommt nicht rechtzeitig", { [`${HERMES}/assets/schrift.woff2`]: () => FEHLT, [`${HERMES}/assets/caesar.webp`]: () => ohneAntwort(1050) }, 3],
]) {
  test(`Der Käufer kommt trotzdem an, und der Lasttreiber meldet die gescheiterten Ladevorgänge: ${fall}`, async (t) => {
    const { belege } = await fahreKaeufer(t, { zustand: (email) => konto(email, true), stoerung });
    assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: true, wartezeitMs: 0, rufnummerNachMs: 0, gescheiterteLadevorgaenge }]);
  });
}

for (const [fall, pfad, antwort, grund] of [
  ["antwortet Hermes auf die Bezahlseite mit 503", "/app/bezahlen", jsonAntwort({}, HTTP_NICHT_VERFUEGBAR), "Serverfehler (HTTP 503)"],
  ["bremst Hermes ein Skript der Bezahlseite mit 429", "/_astro/bezahlen.js", jsonAntwort({}, HTTP_ZU_VIELE), "abgewiesen (HTTP 429)"],
  ["kommt ein Stylesheet nicht rechtzeitig", "/_astro/gemeinsam.css", ohneAntwort(1050), "Zeitüberschreitung"],
  ["bremst Hermes die Bezahlseite mit 429", "/app/bezahlen", jsonAntwort({}, HTTP_ZU_VIELE), "abgewiesen (HTTP 429)"],
  ["fehlt nach dem Bezahlen ein Skript des Kontos", "/_astro/konto.js", FEHLT, "unerwartete Antwort (HTTP 404)"],
]) {
  test(`Der Käufer scheitert im Schritt Website: ${fall}`, async (t) => {
    const { belege } = await fahreKaeufer(t, { zustand: (email) => konto(email, true), stoerung: { [`${HERMES}${pfad}`]: () => antwort } });
    assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: false, schritt: "Website", grund, gescheiterteLadevorgaenge: 1 }]);
  });
}

for (const [fall, antwort, grund] of [
  ["bremst Hermes sie mit 429", jsonAntwort({}, HTTP_ZU_VIELE), "abgewiesen (HTTP 429)"],
  ["antwortet Hermes mit 503", jsonAntwort({}, HTTP_NICHT_VERFUEGBAR), "Serverfehler (HTTP 503)"],
  ["antwortet Hermes nicht rechtzeitig", ohneAntwort(1050), "Zeitüberschreitung"],
]) {
  test(`Scheitert auf der Bezahlseite die Abfrage nach einem bestehenden Abo, kommt der Käufer nicht zur Kasse: ${fall}`, async (t) => {
    const { belege, angefragt } = await fahreKaeufer(t, { zustand: (email) => konto(email, true), stoerung: { [`${HERMES}${BESTEHENDES_ABO}`]: () => antwort } });
    assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: false, schritt: "Website", grund }]);
    assert.ok(!angefragt.includes(KASSE_OEFFNEN), `keine Kasse, angefragt wurden: ${angefragt.join(", ")}`);
  });
}

test("Lädt schon die Bezahlseite nicht, öffnet der Käufer keine Kasse", async (t) => {
  const { angefragt } = await fahreKaeufer(t, { zustand: (email) => konto(email, true), stoerung: { [`${HERMES}/app/bezahlen`]: () => jsonAntwort({}, HTTP_NICHT_VERFUEGBAR) } });
  assert.deepEqual(angefragt.filter((pfad) => pfad.startsWith("/api/self-service") || pfad.startsWith("/ersatz")), []);
});

const zurueckNach = (ziel) => ({ ...jsonAntwort({}, HTTP_WEITERLEITUNG), headers: { Location: ziel } });

for (const [fall, weg, antwort, schritt, grund] of [
  ["weist Hermes das Öffnen der Kasse mit 429 ab", `${HERMES}${KASSE_OEFFNEN}`, jsonAntwort({}, HTTP_ZU_VIELE), "Kasse öffnen", "abgewiesen (HTTP 429)"],
  ["antwortet Hermes beim Öffnen der Kasse nicht rechtzeitig", `${HERMES}${KASSE_OEFFNEN}`, ohneAntwort(1050), "Kasse öffnen", "Zeitüberschreitung"],
  ["antwortet Hermes auf die Zustimmung mit 503", `${HERMES}${KASSE_BEREIT}`, jsonAntwort({}, HTTP_NICHT_VERFUEGBAR), "Zustimmen", "Serverfehler (HTTP 503)"],
  ["ist die Zahlungsseite nicht erreichbar", `${ERSATZ}${KASSE_BEZAHLEN}`, ohneAntwort(1212), "Bezahlen", "keine Verbindung (1212)"],
  ["antwortet Hermes auf die Rückkehr nicht rechtzeitig", `${HERMES}${KASSE_RUECKKEHR}`, ohneAntwort(1050), "Rückkehr", "Zeitüberschreitung"],
  ["führt die Rückkehr ohne Sitzung zu einer offenen Zahlung", `${HERMES}${KASSE_RUECKKEHR}`, zurueckNach("/app?sub=pending&plan=starter"), "Rückkehr", "nicht angemeldet (sub=pending)"],
  ["führt die Rückkehr ohne Sitzung zur Anmeldung", `${HERMES}${KASSE_RUECKKEHR}`, zurueckNach("/auth/login"), "Rückkehr", "nicht angemeldet (/auth/login)"],
  ["lehnt sein Konto die Sitzung eine Minute lang ab", `${HERMES}${ZUSTAND}`, jsonAntwort({}, HTTP_NICHT_ANGEMELDET), "Konto", "unerwartete Antwort (HTTP 401)"],
  ["antwortet sein Konto bis zuletzt nicht rechtzeitig", `${HERMES}${ZUSTAND}`, ohneAntwort(1050), "Konto", "Zeitüberschreitung"],
  ["landet er im Konto eines anderen", `${HERMES}${ZUSTAND}`, konto("jemand.anderes@last.invalid", true), "Konto", "falsches Konto"],
]) {
  test(`Scheitert ein Käufer, meldet der Lasttreiber Schritt und Grund: ${fall}`, async (t) => {
    const { belege } = await fahreKaeufer(t, { zustand: (email) => konto(email, true), stoerung: { [weg]: () => antwort } });
    assert.deepEqual(belege(), [{ kaeufer: 0, angekommen: false, schritt, grund }]);
  });
}

for (const [fall, zustand, grund] of [
  ["antwortet Hermes bis zuletzt, aber ohne Nummer, fehlt die Nummer", (email) => konto(email, false), "nummer_fehlt"],
  ["bremst Hermes die Abfragen bis zuletzt mit 429, liegt es an der Bremse", (email) => (vergangenMin() < 1 ? konto(email, false) : jsonAntwort({}, HTTP_ZU_VIELE)), "kontostand_begrenzt"],
  ["antwortet Hermes bis zuletzt mit 503, liegt es am Konto", (email) => (vergangenMin() < 1 ? konto(email, false) : jsonAntwort({}, HTTP_NICHT_VERFUEGBAR)), "HTTP 503"],
  ["bremst Hermes nur zwischendurch, zählt die letzte Antwort", (email) => (vergangenMin() > 1 && vergangenMin() < 5 ? jsonAntwort({}, HTTP_ZU_VIELE) : konto(email, false)), "nummer_fehlt"],
]) {
  test(`Hat ein angekommener Käufer nach 60 Minuten keine Rufnummer, nennt die Fehlerzeile den Grund: ${fall}`, async (t) => {
    const { fehlerzeilen } = await fahreKaeufer(t, { zustand });
    assert.deepEqual(fehlerzeilen, [`ablauf_fehler | kaeufer | route_kontostand | ${grund}`]);
  });
}

for (const [fall, zustand, stoerung, sekunden] of [
  ["nach 42 Sekunden im Konto ankommt, auch wenn seine Rufnummer erst nach 98 Sekunden da ist", (email) => (uhr.vergangenMs < 42_000 ? jsonAntwort({}, HTTP_NICHT_ANGEMELDET) : konto(email, uhr.vergangenMs >= 98_000)), {}, 42],
  ["nach 30 Sekunden an der Kasse abgewiesen wird", (email) => konto(email, true), { [`${HERMES}${KASSE_OEFFNEN}`]: () => jsonAntwort({}, HTTP_ZU_VIELE) }, 30],
  ["nach 30 Sekunden bezahlt und dann 60 Sekunden vergeblich auf sein Konto wartet", () => jsonAntwort({}, HTTP_NICHT_ANGEMELDET), {}, 90],
]) {
  test(`Der Lasttreiber meldet, wann ein Käufer angekommen oder gescheitert ist, denn so lange gelten die Messwerte: ${sekunden} Sekunden nach Beginn der Last, wenn er ${fall}`, async (t) => {
    const { fertigNachS } = await fahreKaeufer(t, { nummer: 500, zustand, stoerung });
    assert.deepEqual(fertigNachS(), [sekunden]);
  });
}

for (const [versuch, sekunden] of [
  [1, 4],
  [90, 4],
  [91, 30],
]) {
  test(`Nach der ${versuch}. Abfrage der Rufnummer wartet der Käufer wie die Website ${sekunden} Sekunden`, () => {
    assert.equal(arten.pauseBisNaechsteAbfrageS(versuch), sekunden);
  });
}
