import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { format } from "node:util";

import { neueTestdatenbank } from "../testdatenbank.js";
import { hauptPoolAus, poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import {
  ANRUFE_LAUFEND_PATH,
  ANRUFPAUSE_PATH,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_SERVICE_UNAVAILABLE,
  SCHLUESSEL,
  DEPLOY_TOKEN,
  FALSCHER_SCHLUESSEL,
  ZU_KURZ,
  COMMIT,
  INSTANZ,
  STANDARD_FRIST_MS,
  ABRUFE_PRO_MINUTE,
  MEHRERE_ABRUFE,
  FEHLERDETAIL,
  KEIN_ZWISCHENSPEICHER,
  konfiguration,
  ohneGrenzwerte,
  bearer,
  abrufen,
  abrufeNacheinander,
  mitStatusroute as mitStatusrouteMit,
  mitApp as mitAppMit,
  stumm,
  pruefeAbgelehnt,
} from "./statusroute-hilfe.mjs";
import { warteAufErgebnis } from "./instanz-ausgabe.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

const pools = poolAufTestdatenbank(await neueTestdatenbank());
Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const DATENORDNER = fs.mkdtempSync(path.join(os.tmpdir(), "statusroute-"));
const { config } = await import("../../src/config.ts");
Object.assign(config.server, {
  dataDir: DATENORDNER,
  webDistDir: path.join(DATENORDNER, "web"),
  deployedCommit: COMMIT,
});
config.telemetry.telemetryInstanceId = INSTANZ;
Object.assign(config.auth, {
  deployToken: DEPLOY_TOKEN,
  statusToken: SCHLUESSEL,
  sessionSecret: "",
});
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { buildApp } = await import("../../src/app.js");
const pool = hauptPoolAus(pools);
const { starteHermesAufTestdatenbank } = await import("../pg-helpers.js");

after(() => fs.rmSync(DATENORDNER, { recursive: true, force: true }));

const echteVerbindung = pool.connect.bind(pool);
const datenbank = { verbindungen: 0, verhalten: echteVerbindung };
pool.connect = () => {
  datenbank.verbindungen += 1;
  return datenbank.verhalten();
};

const ECHTE_DATENBANK_ANTWORTET = Object.freeze({ routenOptionen: { datenbankFristMs: STANDARD_FRIST_MS } });
const lehntAb = () => Promise.reject(new Error(FEHLERDETAIL));
const haengt = () => new Promise(() => {});

function datenbankStellen(verhalten = echteVerbindung) {
  Object.assign(datenbank, { verbindungen: 0, verhalten });
}

async function mitStatusroute(einstellung, aufruf) {
  const { makeInternStatusRoutes } = await import("../../src/betrieb/routen/intern-status.ts");
  return mitStatusrouteMit({ speicher, makeInternStatusRoutes }, einstellung, aufruf);
}

async function mitApp(t, aufruf, statusToken = SCHLUESSEL) {
  config.auth.statusToken = statusToken;
  t.after(() => {
    config.auth.statusToken = SCHLUESSEL;
  });
  return mitAppMit({ config, speicher, buildApp }, aufruf);
}

function pruefeZustand(antwort, status, datenbankAntwortet) {
  assert.equal(antwort.status, status);
  assert.equal(antwort.kopf, KEIN_ZWISCHENSPEICHER);
  assert.deepEqual(ohneGrenzwerte(JSON.parse(antwort.text)), {
    datenbank: datenbankAntwortet,
    commit: COMMIT,
    instanz: INSTANZ,
    telnyxSignaturSchluessel: "fehlt",
    webhooksAbgewiesen: 0,
    anrufeUeberHoechstdauer: 0,
  });
  assert.equal(antwort.text.includes(FEHLERDETAIL), false);
}

test("Statusroute: Datenbank antwortet -> 200 mit datenbank true und commit, no-store", async () => {
  datenbankStellen();
  const { ergebnis } = await mitStatusroute(ECHTE_DATENBANK_ANTWORTET, (basis) => abrufen(basis));
  pruefeZustand(ergebnis, HTTP_OK, true);
  assert.equal(datenbank.verbindungen, 1);
});

test("Statusroute: der gestartete Server meldet mit Schluessel 200, datenbank true und den Commit aus RENDER_GIT_COMMIT", async (t) => {
  const server = await starteHermesAufTestdatenbank({ env: { HERMES_STATUS_TOKEN: SCHLUESSEL, RENDER_GIT_COMMIT: COMMIT, RENDER_INSTANCE_ID: INSTANZ } });
  t.after(() => server.stop());
  pruefeZustand(await abrufen(server.localUrl), HTTP_OK, true);
});

test("Statusroute: Datenbank lehnt die Verbindung ab -> 503 mit datenbank false, ohne Fehlertext", async () => {
  datenbankStellen(lehntAb);
  const { ergebnis } = await mitStatusroute({}, (basis) => abrufen(basis));
  pruefeZustand(ergebnis, HTTP_SERVICE_UNAVAILABLE, false);
});

test("Statusroute: Datenbank antwortet nicht in der Frist -> 503 mit datenbank false", async () => {
  datenbankStellen(haengt);
  const { ergebnis } = await mitStatusroute({}, (basis) => abrufen(basis));
  pruefeZustand(ergebnis, HTTP_SERVICE_UNAVAILABLE, false);
});

test("Statusroute: ohne Schluessel, falscher Schluessel, Deploy-Token oder ohne Bearer -> 401, Speicher nicht gefragt", async () => {
  datenbankStellen();
  const faelle = [null, bearer(FALSCHER_SCHLUESSEL), bearer(DEPLOY_TOKEN), SCHLUESSEL];
  const { ergebnis, empfangen } = await stumm(() =>
    mitStatusroute({}, (basis) =>
      Promise.all(faelle.map((authorization) => abrufen(basis, { authorization }))),
    ),
  );
  assert.equal("authorization" in ergebnis[0].gesendet, false);
  assert.equal(empfangen.includes(undefined), true);
  for (const antwort of ergebnis) pruefeAbgelehnt(antwort);
  assert.equal(datenbank.verbindungen, 0);
});

test("Statusroute: statusToken leer, zu kurz oder fehlend -> jeder Abruf 401, Speicher nicht gefragt", async () => {
  for (const statusToken of ["", ZU_KURZ, null]) {
    datenbankStellen();
    const { ergebnis } = await stumm(() =>
      mitStatusroute({ config: konfiguration(statusToken) }, (basis) =>
        abrufen(basis, { authorization: bearer(statusToken) }),
      ),
    );
    pruefeAbgelehnt(ergebnis);
    assert.equal(datenbank.verbindungen, 0);
  }
});

function schneideKonsoleMit(t) {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error"])
    t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  return zeilen;
}

test("Statusroute: nach einem abgelehnten Abruf steht weder der richtige noch der geschickte Schluessel im Protokoll", async (t) => {
  datenbankStellen();
  const zeilen = schneideKonsoleMit(t);
  const { ergebnis } = await mitStatusroute({}, (basis) => abrufen(basis, { authorization: bearer(FALSCHER_SCHLUESSEL) }));
  pruefeAbgelehnt(ergebnis);
  const protokoll = zeilen.join("\n");
  assert.equal(protokoll.includes(SCHLUESSEL), false, "der richtige Schluessel steht im Protokoll");
  assert.equal(protokoll.includes(FALSCHER_SCHLUESSEL), false, "der geschickte Schluessel steht im Protokoll");
});

test("Statusroute: haengende Datenbankprobe wird geteilt, nicht je Abruf neu gestartet", async () => {
  datenbankStellen(haengt);
  const { ergebnis } = await mitStatusroute({}, (basis) =>
    abrufeNacheinander(basis, MEHRERE_ABRUFE),
  );
  assert.deepEqual(
    ergebnis.map(({ status }) => status),
    Array(MEHRERE_ABRUFE).fill(HTTP_SERVICE_UNAVAILABLE),
  );
  assert.equal(datenbank.verbindungen, 1);
});

test("Statusroute: nach gescheiterter Probe startet der naechste Abruf eine neue", async () => {
  datenbankStellen(() => (datenbank.verbindungen === 1 ? lehntAb() : echteVerbindung()));
  const { ergebnis } = await mitStatusroute(ECHTE_DATENBANK_ANTWORTET, (basis) => abrufeNacheinander(basis, 2));
  assert.deepEqual(
    ergebnis.map(({ status }) => status),
    [HTTP_SERVICE_UNAVAILABLE, HTTP_OK],
  );
  assert.equal(datenbank.verbindungen, 2);
});

test("Statusroute: scheitert das Zusammenstellen der Antwort, kommt 500 statt eines haengenden Abrufs", async () => {
  datenbankStellen();
  const kaputteKonfiguration = {
    auth: { statusToken: SCHLUESSEL },
    server: {
      get deployedCommit() {
        throw new Error(FEHLERDETAIL);
      },
    },
  };
  const { ergebnis } = await stumm(() =>
    mitStatusroute({ config: kaputteKonfiguration }, (basis) => abrufen(basis)),
  );
  assert.equal(ergebnis.status, HTTP_INTERNAL_SERVER_ERROR);
});

test("Statusroute: bis zur Grenze je Minute antwortet die Route wie sonst, der Abruf darueber bekommt 429", async () => {
  datenbankStellen();
  const { ergebnis } = await mitStatusroute(ECHTE_DATENBANK_ANTWORTET, (basis) =>
    abrufeNacheinander(basis, ABRUFE_PRO_MINUTE + 1),
  );
  const innerhalb = ergebnis.slice(0, ABRUFE_PRO_MINUTE).map(({ status }) => status);
  assert.deepEqual(new Set(innerhalb), new Set([HTTP_OK]));
  assert.equal(ergebnis[ABRUFE_PRO_MINUTE].status, HTTP_TOO_MANY_REQUESTS);
  assert.equal(datenbank.verbindungen, ABRUFE_PRO_MINUTE);
});

test("Statusroute: auch Abrufe mit falschem Schluessel zaehlen, der Abruf darueber bekommt 429 statt 401", async () => {
  datenbankStellen();
  const falsch = { authorization: bearer(FALSCHER_SCHLUESSEL) };
  const { ergebnis } = await stumm(() =>
    mitStatusroute({}, (basis) => abrufeNacheinander(basis, ABRUFE_PRO_MINUTE + 1, falsch)),
  );
  const innerhalb = ergebnis.slice(0, ABRUFE_PRO_MINUTE).map(({ status }) => status);
  assert.deepEqual(new Set(innerhalb), new Set([HTTP_UNAUTHORIZED]));
  assert.equal(ergebnis[ABRUFE_PRO_MINUTE].status, HTTP_TOO_MANY_REQUESTS);
  assert.equal(datenbank.verbindungen, 0);
});

test("[NIE3] der Status-Schluessel oeffnet /intern/anrufe-laufend nicht, der Deploy-Token unveraendert", async (t) => {
  datenbankStellen();
  const ergebnis = await stumm(() =>
    mitApp(t, async (basis) => [
      await abrufen(basis, { pfad: ANRUFE_LAUFEND_PATH }),
      await abrufen(basis, { pfad: ANRUFE_LAUFEND_PATH, authorization: bearer(DEPLOY_TOKEN) }),
    ]),
  );
  const [mitStatusSchluessel, mitDeployToken] = ergebnis;
  pruefeAbgelehnt(mitStatusSchluessel);
  assert.equal(mitDeployToken.status, HTTP_OK);
  assert.equal(mitDeployToken.kopf, KEIN_ZWISCHENSPEICHER);
  assert.deepEqual(JSON.parse(mitDeployToken.text), { laufend: 0 });
});

function zaehleAngemeldeteAbrufe() {
  let gezaehlt = 0;
  let alleDa;
  const dreiAbrufe = new Promise((fertig) => {
    alleDa = fertig;
  });
  const auth = {
    ...config.auth,
    get statusToken() {
      gezaehlt += 1;
      if (gezaehlt === MEHRERE_ABRUFE) setImmediate(alleDa);
      return SCHLUESSEL;
    },
  };
  return { konfigurationMitZaehler: { ...config, auth }, dreiAbrufe };
}

test("[NIE5] eine haengende Datenbankprobe belegt in der App hoechstens eine Verbindung, die Antwort kommt nach genau 2000 ms als 503", async (t) => {
  datenbankStellen(haengt);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { konfigurationMitZaehler, dreiAbrufe } = zaehleAngemeldeteAbrufe();
  let beantwortet = 0;
  const antworten = await mitAppMit({ config: konfigurationMitZaehler, speicher, buildApp }, async (basis) => {
    const abrufe = Array.from({ length: MEHRERE_ABRUFE }, () => abrufen(basis).finally(() => (beantwortet += 1)));
    await warteAufErgebnis(() => "drei angemeldete Abrufe an der Statusroute", () => dreiAbrufe, t.signal);
    t.mock.timers.tick(STANDARD_FRIST_MS - 1);
    await abrufen(basis, { pfad: "/healthz" });
    assert.equal(beantwortet, 0, "nach 1999 ms ist noch kein Abruf beantwortet");
    t.mock.timers.tick(1);
    return Promise.all(abrufe);
  });
  for (const antwort of antworten) pruefeZustand(antwort, HTTP_SERVICE_UNAVAILABLE, false);
  assert.equal(datenbank.verbindungen, 1);
});

test("[NIE6] der Status-Schluessel oeffnet /intern/anrufpause weder lesend noch schreibend, der Deploy-Token unveraendert", async (t) => {
  datenbankStellen();
  const deploy = bearer(DEPLOY_TOKEN);
  const ergebnis = await stumm(() =>
    mitApp(t, async (basis) => ({
      statusLesen: await abrufen(basis, { pfad: ANRUFPAUSE_PATH }),
      statusSchreiben: await abrufen(basis, { pfad: ANRUFPAUSE_PATH, koerper: { an: true } }),
      pauseNachStatusSchluessel: await speicher.anrufpauseGelesen(),
      deployLesen: await abrufen(basis, { pfad: ANRUFPAUSE_PATH, authorization: deploy }),
      deploySchreiben: await abrufen(basis, {
        pfad: ANRUFPAUSE_PATH,
        authorization: deploy,
        koerper: { an: true },
      }),
      pauseNachDeployToken: await speicher.anrufpauseGelesen(),
      zurueck: await abrufen(basis, {
        pfad: ANRUFPAUSE_PATH,
        authorization: deploy,
        koerper: { an: false },
      }),
    })),
  );
  pruefeAbgelehnt(ergebnis.statusLesen);
  pruefeAbgelehnt(ergebnis.statusSchreiben);
  assert.equal(ergebnis.pauseNachStatusSchluessel, false);
  assert.equal(ergebnis.deployLesen.status, HTTP_OK);
  assert.deepEqual(JSON.parse(ergebnis.deployLesen.text), { an: false });
  assert.equal(ergebnis.deploySchreiben.status, HTTP_OK);
  assert.deepEqual(JSON.parse(ergebnis.deploySchreiben.text), { an: true });
  assert.equal(ergebnis.pauseNachDeployToken, true);
  assert.deepEqual(JSON.parse(ergebnis.zurueck.text), { an: false });
});
