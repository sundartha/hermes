import { test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import {
  MELDE_PFAD,
  MELDE_TOKEN,
  antwortetMit,
  antwortetNie,
  lebenszeichenZeilen,
  mitEmpfaenger,
  mitGemeldetemDienstAufPostgres,
  mitLebenszeichenDienstAufPostgres,
  meldeZielOhneLauscher,
  quellenVon,
  wirdWahr,
} from "./lebenszeichen-hilfe.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_OHNE_INHALT = 204;
const HTTP_FEHLER = 500;

const SCHNELLER_TAKT = { HERZSCHLAG_TAKT_MS: "20" };
const LANGE_FRIST = { HERZSCHLAG_FRIST_MS: "60000" };
const TAKT_LAENGER_ALS_FRIST = "300";
const FRIST_KUERZER_ALS_TAKT = "150";
const MELDUNGEN_OHNE_AUFHALTEN = 3;

const GESUND_MELDUNGEN = 5;

const MELDET_NICHT = "Lebenszeichen: gesunder Dienst meldet nicht an die Herzschlag-Adresse";
const KEINE_LOGZEILE = "Lebenszeichen: gescheiterte Meldung ergibt nicht die erwartete Logzeile";
const NICHT_ABGEBROCHEN =
  "Lebenszeichen: nie beantwortete Meldung wird nach der Frist nicht abgebrochen";
const KEIN_FOLGETAKT = "Lebenszeichen: nach einer gescheiterten Meldung kommt keine weitere";
const WARNUNG_TROTZ_ERFOLG = "Lebenszeichen: Warnung im Log trotz gelungener Meldung";
const ADRESSE_IM_LOG = "Lebenszeichen: ein Teil der Herzschlag-Adresse steht im Log";

const JEDE_ZEILE = "";
const FREMDER_HOST = "herzschlag.example.test";
const IN_ANFUEHRUNGSZEICHEN = `"https://${FREMDER_HOST}${MELDE_PFAD}"`;
const OHNE_SCHEMA_MIT_LEERZEICHEN = ` ${FREMDER_HOST}${MELDE_PFAD} `;

async function datenbankUmgebung(t) {
  const datenbank = await echteDatenbank(t);
  return datenbank && { DATABASE_URL: datenbank.adresse };
}

function assertOhneAdresse(dienst, adressTeile) {
  for (const teil of adressTeile) assert.equal(dienst.stdout.includes(teil), false, ADRESSE_IM_LOG);
}

function zeilenMit(dienst, teil) {
  return lebenszeichenZeilen(dienst).filter((zeile) => zeile.includes(teil));
}

async function assertZeilen(t, dienst, { teil, anzahl = 1 }) {
  const erschienen = await wirdWahr(t, quellenVon(dienst), () => zeilenMit(dienst, teil).length >= anzahl);
  assert.equal(erschienen, true, KEINE_LOGZEILE);
}

async function assertDienstUnberuehrt(dienst) {
  const antwort = await abrufMitFrist(`${dienst.localUrl}/healthz`);
  assert.equal(antwort.status, HTTP_OK, "Lebenszeichen: /healthz weicht von 200 ab");
  assert.equal(dienst.child.exitCode, null, "Lebenszeichen: der Dienst ist beendet");
  for (const wort of ["uncaughtException", "unhandledRejection"]) {
    assert.equal(dienst.stdout.includes(wort), false, `Lebenszeichen: ${wort} im Log`);
  }
}

test("Lebenszeichen: ein gesunder Dienst meldet immer wieder an die hinterlegte Adresse und ergibt keine Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OK), umgebung: { ...SCHNELLER_TAKT, ...LANGE_FRIST, ...datenbank } },
    async (dienst, empfaenger) => {
      const genug = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= GESUND_MELDUNGEN);
      assert.equal(genug, true, MELDET_NICHT);
      const anDieAdresse = empfaenger.meldungen.every(({ pfad }) => pfad === MELDE_PFAD);
      assert.equal(anDieAdresse, true, "Lebenszeichen: Meldung ging an einen anderen Pfad");
      assert.equal(lebenszeichenZeilen(dienst).length, 0, WARNUNG_TROTZ_ERFOLG);
    },
  );
});

test("Lebenszeichen: eine Antwort 204 ohne Inhalt gilt als gelungen und ergibt keine Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OHNE_INHALT), umgebung: { ...SCHNELLER_TAKT, ...LANGE_FRIST, ...datenbank } },
    async (dienst, empfaenger) => {
      const genug = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= GESUND_MELDUNGEN);
      assert.equal(genug, true, MELDET_NICHT);
      assert.equal(lebenszeichenZeilen(dienst).length, 0, WARNUNG_TROTZ_ERFOLG);
    },
  );
});

test("Lebenszeichen: Antwort 500 ergibt einen Logeintrag ohne Adresse, der Takt läuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_FEHLER), umgebung: { ...SCHNELLER_TAKT, ...datenbank } },
    async (dienst, empfaenger) => {
      await assertZeilen(t, dienst, { teil: "HTTP 500", anzahl: 2 });
      assertOhneAdresse(dienst, empfaenger.adressTeile);
    },
  );
});

test("Lebenszeichen: eine unerreichbare Adresse nennt die Fehlerart des Netzes ohne Adresse, der Takt läuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  const { adresse, adressTeile } = meldeZielOhneLauscher();
  await mitLebenszeichenDienstAufPostgres({ HERZSCHLAG_URL: adresse, ...SCHNELLER_TAKT, ...datenbank }, async (dienst) => {
    await assertZeilen(t, dienst, { teil: "ECONNREFUSED", anzahl: 2 });
    assertOhneAdresse(dienst, adressTeile);
  });
});

test("Lebenszeichen: eine nie beantwortete Meldung wird nach der Frist abgebrochen und nennt TimeoutError ohne Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    {
      antworte: antwortetNie,
      umgebung: {
        HERZSCHLAG_TAKT_MS: TAKT_LAENGER_ALS_FRIST,
        HERZSCHLAG_FRIST_MS: FRIST_KUERZER_ALS_TAKT,
        ...datenbank,
      },
    },
    async (dienst, empfaenger) => {
      const abgebrochen = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.verbindungen.abgebrochen >= 1);
      assert.equal(abgebrochen, true, NICHT_ABGEBROCHEN);
      await assertZeilen(t, dienst, { teil: "TimeoutError" });
      assert.equal(await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= 2), true, KEIN_FOLGETAKT);
      assertOhneAdresse(dienst, empfaenger.adressTeile);
    },
  );
});

test("[NIE1] eine ungültige Adresse mit erfundenem Token steht in keiner Form im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  for (const adresse of [IN_ANFUEHRUNGSZEICHEN, OHNE_SCHEMA_MIT_LEERZEICHEN]) {
    await mitLebenszeichenDienstAufPostgres({ HERZSCHLAG_URL: adresse, ...SCHNELLER_TAKT, ...datenbank }, async (dienst) => {
      await assertZeilen(t, dienst, { teil: JEDE_ZEILE });
      assertOhneAdresse(dienst, [adresse, adresse.trim(), MELDE_TOKEN, FREMDER_HOST]);
    });
  }
});

test("[NIE3] bei Antwort 500 läuft der Dienst unverändert weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_FEHLER), umgebung: { ...SCHNELLER_TAKT, ...datenbank } },
    async (dienst) => {
      await assertZeilen(t, dienst, { teil: "HTTP 500", anzahl: 2 });
      await assertDienstUnberuehrt(dienst);
    },
  );
});

test("[NIE3] bei einer ungültigen Adresse läuft der Dienst unverändert weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitLebenszeichenDienstAufPostgres(
    { HERZSCHLAG_URL: IN_ANFUEHRUNGSZEICHEN, ...SCHNELLER_TAKT, ...datenbank },
    async (dienst) => {
      await assertZeilen(t, dienst, { teil: JEDE_ZEILE, anzahl: 2 });
      await assertDienstUnberuehrt(dienst);
    },
  );
});

test("[NIE4] eine nie beantwortete Meldung hält den nächsten Takt nicht auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitEmpfaenger(antwortetNie, async (empfaenger) => {
    const umgebung = {
      HERZSCHLAG_URL: empfaenger.adresse,
      ...LANGE_FRIST,
      ...SCHNELLER_TAKT,
      ...datenbank,
    };
    await mitLebenszeichenDienstAufPostgres(umgebung, async (dienst) => {
      const weitere = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= MELDUNGEN_OHNE_AUFHALTEN);
      assert.equal(weitere, true, "Lebenszeichen: der Takt wartet auf die offene Meldung");
      assert.equal(
        empfaenger.verbindungen.abgebrochen,
        0,
        "Lebenszeichen: die erste Meldung ist nicht mehr offen",
      );
    });
  });
});
