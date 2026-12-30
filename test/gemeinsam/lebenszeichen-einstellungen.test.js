import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";
import { abrufMitFrist } from "./antwortfrist.mjs";

const ADRESSE = "HERZSCHLAG_URL";
const TAKT = "HERZSCHLAG_TAKT_MS";
const VERZUG = "HERZSCHLAG_VERZUG_GRENZE_MS";
const FRIST = "HERZSCHLAG_FRIST_MS";
const ALLE_VARIABLEN = [ADRESSE, TAKT, VERZUG, FRIST];

const ZAHL_EINSTELLUNGEN = [
  { variable: TAKT, schluessel: "herzschlagTaktMs", standard: 60_000, untergrenze: 10, obergrenze: 3_600_000 },
  { variable: VERZUG, schluessel: "herzschlagVerzugGrenzeMs", standard: 2_000, untergrenze: 5, obergrenze: 60_000 },
  { variable: FRIST, schluessel: "herzschlagFristMs", standard: 5_000, untergrenze: 10, obergrenze: 60_000 },
];

const BEISPIEL_ADRESSE = "https://herzschlag.example.test/api/v1/heartbeat/probe";

async function konfigurationBei(umgebung, laden) {
  const gesichert = ALLE_VARIABLEN.map((name) => [name, process.env[name]]);
  for (const name of ALLE_VARIABLEN) delete process.env[name];
  Object.assign(process.env, umgebung);
  try {
    const frisch = await laden();
    return { server: frisch.config.server, befunde: frisch.configFatalErrors() };
  } finally {
    for (const [name, wert] of gesichert) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
  }
}

function befundeZu(befunde, variable) {
  return befunde.filter((befund) => befund.includes(variable));
}

function umgebungAusWerten(wertVon) {
  return Object.fromEntries(ZAHL_EINSTELLUNGEN.map((zeile) => [zeile.variable, String(wertVon(zeile))]));
}

const alleZahlenAuf = (wert) => umgebungAusWerten(() => wert);

const UNGUELTIGE_KONFIGURATIONEN = [
  { umgebung: alleZahlenAuf("0"), laden: () => import("../../src/config.ts?lebenszeichen-null") },
  { umgebung: alleZahlenAuf("-1"), laden: () => import("../../src/config.ts?lebenszeichen-negativ") },
  { umgebung: alleZahlenAuf("keine-zahl"), laden: () => import("../../src/config.ts?lebenszeichen-keine-zahl") },
  {
    umgebung: umgebungAusWerten(({ untergrenze }) => untergrenze - 1),
    laden: () => import("../../src/config.ts?lebenszeichen-unter-untergrenze"),
  },
];

const GUELTIGE_KONFIGURATIONEN = [
  {
    beschreibung: "Standardwerte",
    umgebung: {},
    erwartet: ({ standard }) => standard,
    laden: () => import("../../src/config.ts?lebenszeichen-standard"),
  },
  {
    beschreibung: "Untergrenzen",
    umgebung: umgebungAusWerten(({ untergrenze }) => untergrenze),
    erwartet: ({ untergrenze }) => untergrenze,
    laden: () => import("../../src/config.ts?lebenszeichen-untergrenzen"),
  },
  {
    beschreibung: "Obergrenzen",
    umgebung: umgebungAusWerten(({ obergrenze }) => obergrenze),
    erwartet: ({ obergrenze }) => obergrenze,
    laden: () => import("../../src/config.ts?lebenszeichen-obergrenzen"),
  },
];

test("Lebenszeichen: ungültige Werte verweigern den Start, die Ausgabe nennt jede Variable, und nichts geht an die Adresse", async () => {
  const empfaenger = await starteAnbieterServer(({ res, vermerke }) => {
    vermerke("meldung");
    res.end();
  });
  try {
    const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
      env: { [TAKT]: "0", [VERZUG]: "-1", [FRIST]: "keine-zahl", [ADRESSE]: empfaenger.url },
    });
    assert.equal(code, 1, `erwartet Exit 1, Ausgabe:\n${output}`);
    for (const { variable } of ZAHL_EINSTELLUNGEN) {
      assert.ok(output.includes(variable), `die Ausgabe nennt ${variable} nicht:\n${output}`);
    }
    assert.deepEqual(empfaenger.anfragen, [], "Meldung trotz verweigertem Start");
  } finally {
    await empfaenger.close();
  }
});

test("Lebenszeichen: 0, negativ, keine Zahl und knapp unter der Untergrenze ergeben je Variable einen Befund mit ihrem Namen", async () => {
  for (const { umgebung, laden } of UNGUELTIGE_KONFIGURATIONEN) {
    const { befunde } = await konfigurationBei(umgebung, laden);
    for (const { variable } of ZAHL_EINSTELLUNGEN) {
      assert.equal(befundeZu(befunde, variable).length, 1, `${variable}=${umgebung[variable]}`);
    }
  }
});

test("Lebenszeichen: Standardwerte und Werte an den Grenzen gelten unverändert und ohne Befund", async () => {
  for (const { beschreibung, umgebung, erwartet, laden } of GUELTIGE_KONFIGURATIONEN) {
    const { server, befunde } = await konfigurationBei(umgebung, laden);
    for (const zeile of ZAHL_EINSTELLUNGEN) {
      assert.equal(server[zeile.schluessel], erwartet(zeile), `${beschreibung}: ${zeile.variable}`);
      assert.deepEqual(befundeZu(befunde, zeile.variable), [], `${beschreibung}: ${zeile.variable}`);
    }
  }
});

test("Lebenszeichen: ein Wert über der Obergrenze bleibt ohne Befund auf der Obergrenze", async () => {
  const { server, befunde } = await konfigurationBei(
    umgebungAusWerten(({ obergrenze }) => obergrenze + 1),
    () => import("../../src/config.ts?lebenszeichen-ueber-obergrenze"),
  );
  for (const { variable, schluessel, obergrenze } of ZAHL_EINSTELLUNGEN) {
    assert.equal(server[schluessel], obergrenze, variable);
    assert.deepEqual(befundeZu(befunde, variable), [], variable);
  }
});

test("Lebenszeichen: die Adresse kommt unverändert in die Einstellung, ohne Wert ist sie leer", async () => {
  const mitAdresse = await konfigurationBei(
    { [ADRESSE]: BEISPIEL_ADRESSE },
    () => import("../../src/config.ts?lebenszeichen-mit-adresse"),
  );
  assert.equal(mitAdresse.server.herzschlagUrl, BEISPIEL_ADRESSE);

  const ohneAdresse = await konfigurationBei({}, () => import("../../src/config.ts?lebenszeichen-ohne-adresse"));
  assert.equal(ohneAdresse.server.herzschlagUrl, "");
});

test("Lebenszeichen: Hermes startet mit den kleinsten erlaubten Werten", async () => {
  const srv = await starteHermesAufTestdatenbank({ env: umgebungAusWerten(({ untergrenze }) => untergrenze) });
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
  } finally {
    await srv.stop();
  }
});
