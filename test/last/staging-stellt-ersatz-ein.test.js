import assert from "node:assert/strict";
import { test } from "node:test";

import { fuehreBestandAus } from "../../scripts/last/bestand.mjs";
import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT, RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, gestellterBestand } from "./bestand-welt.js";
import { baueErsatz, kenntDenWegNicht, SETZEN_PFAD, WERTE_DER_LASTLAEUFE } from "./ersatz-attrappe.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { UMGEBUNG as UMGEBUNG_GRENZEN, WIRKSAM, ZWEI_INSTANZEN } from "./grenzen-welt.js";

const RENDER = "http://127.0.0.1:9";
const ERSATZ = UMGEBUNG_GRENZEN.STAGING_ERSATZ_ADRESSE;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVERFEHLER = 500;
const VOM_LETZTEN_LAUF = Object.freeze({ fehlerquote: 2, rueckfrageAnteil: 0, gespraechMs: 2000 });
const ARTEN = [undefined, "kurz", "last", "spitze", "dauer", "stress", "ausfall", "grenzen"];
const UMGEBUNG = Object.freeze({ ...UMGEBUNG_GRENZEN, RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL, RENDER_API_URL: RENDER, STAGING_DATENBANK_URL: DATENBANK_ADRESSE });
const K6_GESTARTET = new Error("k6 gestartet");
const UHR = { jetzt: () => 0, warten: () => new Promise((weiter) => setImmediate(weiter)) };

const json = (wert, kopf = {}) => new Response(JSON.stringify(wert), { status: HTTP_OK, headers: kopf });

function baueStaging({ ersatz, commit = UMGEBUNG.GITHUB_SHA, anrufe = "attrappe" }) {
  let abrufe = 0;
  const wege = {
    "/healthz": () => json({ commit, instanz: ZWEI_INSTANZEN[abrufe++ % ZWEI_INSTANZEN.length] }),
    "/intern/status": () => json({ grenzen: WIRKSAM }, { "x-hermes-anrufe": anrufe }),
    "/auth/login": () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize` } }),
  };
  return async (adresse, optionen) => {
    const { origin, pathname } = new URL(adresse);
    if (origin === ERSATZ) return ersatz(adresse, optionen);
    assert.equal(origin, STAGING_ADRESSE);
    return wege[pathname]();
  };
}

function stelleRenderNach(t) {
  const echtesFetch = globalThis.fetch;
  const aenderungen = [];
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    if (!String(adresse).startsWith(`${RENDER}/`)) return echtesFetch(adresse, optionen);
    if ((optionen.method ?? "GET") !== "GET") aenderungen.push(String(adresse));
    return json({ id: STAGING_DIENST, ownerId: "tea-erfunden", autoDeployTrigger: "off", serviceDetails: { url: STAGING_ADRESSE } });
  });
  return aenderungen;
}

async function starteLauf(t, { art, ersatz, staging = {}, beiK6 = () => {} }) {
  const render = stelleRenderNach(t);
  const k6 = [];
  const fuehreAus = async (_befehl, konfiguration) => {
    k6.push(konfiguration);
    await beiK6();
    throw K6_GESTARTET;
  };
  const fehler = await fuehreStagingLastlaufAus({ umgebung: { ...UMGEBUNG, ART: art }, abfrage: baueStaging({ ersatz, ...staging }), oeffneDatenbank: gestellterBestand(), fuehreAus, uhr: UHR }).then(
    () => assert.fail("der Lauf endet spaetestens beim Start von k6"),
    (grund) => grund,
  );
  return { meldung: fehler.message, k6, render };
}

async function abbruchVorDerLast(t, { art, fall, staging }) {
  const ersatz = baueErsatz({ vorher: VOM_LETZTEN_LAUF, ...fall });
  const { meldung, k6, render } = await starteLauf(t, { art, ersatz: ersatz.abfrage, staging });
  assert.deepEqual(k6, [], "k6 startet nicht, es entsteht kein Kunde und kein Anruf");
  assert.deepEqual(render, [], "Staging wird nicht neu gestartet");
  assert.match(meldung, /^Staging-Lastlauf abgebrochen: [^\n]+$/);
  assert.ok(!meldung.includes(ERSATZ_ZUGANG_TESTWERT), "die Meldung verraet den Zugang des Ersatzes nicht");
  return { meldung, ersatz };
}

async function echterErsatzNachLetztemLauf(t) {
  const server = await starteErsatz(t);
  const antwort = await server.hole(SETZEN_PFAD, { method: "POST", headers: ZUGANGS_KOPF, body: JSON.stringify(VOM_LETZTEN_LAUF) });
  assert.equal(antwort.status, HTTP_OK);
  const werte = async () => {
    const { fehlerquote, rueckfrageAnteil, gespraechMs } = await server.status();
    return { fehlerquote, rueckfrageAnteil, gespraechMs };
  };
  return { werte, abfrage: (adresse, optionen) => server.hole(new URL(adresse).pathname, optionen) };
}

for (const art of ARTEN) {
  test(`Lastlauf ${art ?? "ohne Art"}: stellt den echten Ersatz-Server selbst auf die Werte der Lastlaeufe, egal was vom letzten Lauf uebrig ist`, async (t) => {
    const ersatz = await echterErsatzNachLetztemLauf(t);
    let beimStart;
    const beiK6 = async () => {
      beimStart = await ersatz.werte();
    };
    const { meldung } = await starteLauf(t, { art, ersatz: ersatz.abfrage, beiK6 });
    assert.equal(meldung, K6_GESTARTET.message, "der Lauf erreicht k6");
    assert.deepEqual(beimStart, { fehlerquote: 0, rueckfrageAnteil: 10, gespraechMs: 50_000 }, "diese Werte gelten am Ersatz-Server, wenn k6 startet");
  });

  test(`Lastlauf ${art ?? "ohne Art"}: kennt der Ersatz-Server das Setzen der Werte nicht, endet der Lauf vor der Last und sagt, dass er ausgeliefert werden muss`, async (t) => {
    const { meldung } = await abbruchVorDerLast(t, { art, fall: { setzen: kenntDenWegNicht } });
    assert.match(meldung, /abgebrochen: ersatz_veraltet: .*Ersatz-Server.*Stand des Laufs.*ausgeliefert/);
  });
}

test("Bestand Teil: stellt den echten Ersatz-Server selbst auf kurze Gespraeche, egal was vom letzten Lauf uebrig ist", async (t) => {
  const ersatz = await echterErsatzNachLetztemLauf(t);
  let beimStart;
  const lauf = fuehreBestandAus("teil", {
    umgebung: { ...UMGEBUNG, BESTAND: "S1", TEIL: "0", KUNDEN_VORHER: "0", NUMMER_AB: "0", STAGING_DATENBANK_URL: "postgres://datenbank.example.invalid/hermes" },
    abfrage: baueStaging({ ersatz: ersatz.abfrage }),
    oeffneDatenbank: async () => ({ groesse: async () => 0, schliessen: async () => {} }),
    haengeAn: () => {},
    ausgabe: () => {},
    fuehreAus: async () => {
      beimStart = await ersatz.werte();
    },
  });
  await lauf.catch((fehler) => assert.fail(`der Teil erreicht k6, brach aber ab: ${fehler.message}`));
  assert.deepEqual(beimStart, { fehlerquote: 0, rueckfrageAnteil: 10, gespraechMs: 2000 }, "diese Werte gelten am Ersatz-Server, wenn k6 startet");
});

const NICHT_BESTAETIGT = [
  ["eine andere Fehlerquote", "fehlerquote", 2],
  ["eine Fehlerquote von nur 0,1", "fehlerquote", 0.1],
  ["keine Fehlerquote", "fehlerquote", undefined],
  ["null als Fehlerquote", "fehlerquote", null],
  ["die Fehlerquote als Text", "fehlerquote", "0"],
  ["einen anderen Rueckfrage-Anteil", "rueckfrageAnteil", 20],
  ["keinen Rueckfrage-Anteil", "rueckfrageAnteil", undefined],
  ["den Rueckfrage-Anteil als Text", "rueckfrageAnteil", "10"],
  ["eine andere Gespraechsdauer", "gespraechMs", 2000],
  ["keine Gespraechsdauer", "gespraechMs", undefined],
  ["die Gespraechsdauer als Text", "gespraechMs", "50000"],
];

for (const [name, feld, ist] of NICHT_BESTAETIGT) {
  test(`Lastlauf: meldet der Ersatz-Server nach dem Setzen ${name}, endet der Lauf vor k6 und nennt Name, Soll und Ist`, async (t) => {
    const { meldung } = await abbruchVorDerLast(t, { fall: { status: (stand) => json({ ...stand, [feld]: ist }) } });
    assert.match(meldung, /abgebrochen: ersatz_einstellungen_nicht_bestaetigt: /);
    assert.match(meldung, new RegExp(`\\b${feld}\\b`));
    assert.match(meldung, new RegExp(`\\bsoll\\D*${WERTE_DER_LASTLAEUFE[feld]}(?![\\d.])`, "i"));
    if (ist !== undefined && ist !== null) assert.match(meldung, new RegExp(`\\bist\\D*${ist}(?![\\d.])`, "i"));
  });
}

for (const status of [HTTP_UNAUTHORIZED, HTTP_SERVERFEHLER]) {
  test(`Lastlauf: lehnt der Ersatz-Server das Setzen mit ${status} ab, endet der Lauf vor k6 und nennt den HTTP-Status, auch wenn die Werte zufaellig stimmen`, async (t) => {
    const setzen = () => new Response("{}", { status });
    const { meldung } = await abbruchVorDerLast(t, { fall: { vorher: WERTE_DER_LASTLAEUFE, setzen } });
    assert.match(meldung, /abgebrochen: ersatz_einstellungen_nicht_bestaetigt: /);
    assert.match(meldung, new RegExp(`\\b${status}\\b`));
  });
}

test("Lastlauf: ist der Ersatz-Server beim Setzen nicht erreichbar, endet der Lauf vor k6 mit ersatz_nicht_erreichbar", async (t) => {
  const setzen = () => {
    throw new TypeError("fetch failed");
  };
  const { meldung, ersatz } = await abbruchVorDerLast(t, { fall: { setzen } });
  assert.match(meldung, /abgebrochen: ersatz_nicht_erreichbar/);
  assert.deepEqual(ersatz.aufrufe, [`POST ${SETZEN_PFAD}`], "der Lauf scheitert am Setzen");
});

for (const [name, staging, grund] of [
  ["echte Telefonie", { anrufe: "echt" }, /anrufe_nicht_belegt_ohne_echte_telefonie/],
  ["einen anderen Stand", { commit: "f".repeat(UMGEBUNG.GITHUB_SHA.length) }, /stand_unerwartet/],
]) {
  test(`SG-30 Lastlauf: meldet Staging ${name}, veraendert der Lauf am Ersatz-Server nichts`, async (t) => {
    const { meldung, ersatz } = await abbruchVorDerLast(t, { staging });
    assert.match(meldung, grund);
    assert.deepEqual(ersatz.aufrufe, []);
  });
}
