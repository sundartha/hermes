import { test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import {
  MELDE_PFAD,
  MELDE_TOKEN,
  antwortetMit,
  lebenszeichenZeilen,
  mitGemeldetemDienstAufPostgres,
  mitLebenszeichenDienstAufPostgres,
  quellenVon,
  wirdWahr,
} from "./lebenszeichen-hilfe.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;

const SCHNELLER_TAKT = { HERZSCHLAG_TAKT_MS: "20" };
const LANGE_FRIST = { HERZSCHLAG_FRIST_MS: "60000" };
const GESUND_MELDUNGEN = 5;
const MELDUNGEN_TROTZ_FEHLER = 3;
const VERSUCHE_MIT_UNGUELTIGER_ADRESSE = 2;
const FREMDER_HOST = "herzschlag.example.test";
const IN_ANFUEHRUNGSZEICHEN = `"https://${FREMDER_HOST}${MELDE_PFAD}"`;

async function datenbankUmgebung(t) {
  const datenbank = await echteDatenbank(t);
  return datenbank && { DATABASE_URL: datenbank.adresse };
}

function assertOhneAdresse(dienst, adressTeile) {
  for (const teil of adressTeile) assert.equal(dienst.stdout.includes(teil), false, "Lebenszeichen: ein Teil der Herzschlag-Adresse steht im Log");
}

async function assertDienstUnberuehrt(dienst) {
  const antwort = await abrufMitFrist(`${dienst.localUrl}/healthz`);
  assert.equal(antwort.status, HTTP_OK, "Lebenszeichen: /healthz weicht von 200 ab");
  assert.equal(dienst.child.exitCode, null, "Lebenszeichen: der Dienst ist beendet");
  for (const wort of ["uncaughtException", "unhandledRejection"]) {
    assert.equal(dienst.stdout.includes(wort), false, `Lebenszeichen: ${wort} im Log`);
  }
}

test("Lebenszeichen: ein gesunder Dienst meldet immer wieder an die hinterlegte Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OK), umgebung: { ...SCHNELLER_TAKT, ...LANGE_FRIST, ...datenbank } },
    async (dienst, empfaenger) => {
      await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= GESUND_MELDUNGEN);
      const anDieAdresse = empfaenger.meldungen.every(({ pfad }) => pfad === MELDE_PFAD);
      assert.equal(anDieAdresse, true, "Lebenszeichen: Meldung ging an einen anderen Pfad");
    },
  );
});

test("Lebenszeichen: antwortet das Ziel mit 500, meldet Hermes im nächsten Takt wieder, läuft unverändert weiter und nennt die Adresse nicht im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_FEHLER), umgebung: { ...SCHNELLER_TAKT, ...datenbank } },
    async (dienst, empfaenger) => {
      await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= MELDUNGEN_TROTZ_FEHLER);
      await assertDienstUnberuehrt(dienst);
      assertOhneAdresse(dienst, empfaenger.adressTeile);
    },
  );
});

test("Lebenszeichen: bei einer ungültigen Adresse läuft Hermes unverändert weiter und nennt sie nicht im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitLebenszeichenDienstAufPostgres({ HERZSCHLAG_URL: IN_ANFUEHRUNGSZEICHEN, ...SCHNELLER_TAKT, ...datenbank }, async (dienst) => {
    await wirdWahr(t, quellenVon(dienst), () => lebenszeichenZeilen(dienst).length >= VERSUCHE_MIT_UNGUELTIGER_ADRESSE);
    await assertDienstUnberuehrt(dienst);
    assertOhneAdresse(dienst, [MELDE_TOKEN, FREMDER_HOST]);
  });
});
