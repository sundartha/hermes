import { test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./echtes-postgres.js";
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
const MESS_TAKT_MS = 100;
const LANGE_FRIST_MS = "60000";
const NACHLAUF_TAKT_MS = 500;
const NACHLAUF_MINDESTABSTAND_MS = NACHLAUF_TAKT_MS / 2;
const ERSTER_TAKT_MS = 600;
const TAKT_LAENGER_ALS_NACHLAUF = { HERZSCHLAG_TAKT_MS: String(NACHLAUF_TAKT_MS) };
const TAKT_LAENGER_ALS_FRIST = "300";
const FRIST_KUERZER_ALS_TAKT = "150";
const MELDUNGEN_OHNE_AUFHALTEN = 3;

const GESUND_MELDUNGEN = 5;
const MESS_MINDESTSPANNE_MS = (GESUND_MELDUNGEN - 2) * MESS_TAKT_MS;
const ERSTER_TAKT_MINDESTABSTAND_MS = ERSTER_TAKT_MS / 2;

const MELDET_NICHT = "Lebenszeichen: gesunder Dienst meldet nicht an die Herzschlag-Adresse";
const KEINE_LOGZEILE = "Lebenszeichen: gescheiterte Meldung ergibt nicht die erwartete Logzeile";
const NICHT_ABGEBROCHEN =
  "Lebenszeichen: nie beantwortete Meldung wird nach der Frist nicht abgebrochen";
const KEIN_FOLGETAKT = "Lebenszeichen: nach einer gescheiterten Meldung kommt keine weitere";
const EIN_EINTRAG_JE_MELDUNG = "Lebenszeichen: mehr als ein Logeintrag je Meldung";
const WARNUNG_TROTZ_ERFOLG = "Lebenszeichen: Warnung im Log trotz gelungener Meldung";
const ADRESSE_IM_LOG = "Lebenszeichen: ein Teil der Herzschlag-Adresse steht im Log";
const STILLE_OHNE_BELEG =
  "Lebenszeichen: die Stille beim Start belegt nichts, auch mit kurzem Takt kommt keine Meldung";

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

test("Lebenszeichen: ein gesunder Dienst meldet je Takt genau einmal an die hinterlegte Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OK), umgebung: { HERZSCHLAG_TAKT_MS: String(MESS_TAKT_MS), ...datenbank } },
    async (dienst, empfaenger) => {
      const genug = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= GESUND_MELDUNGEN);
      assert.equal(genug, true, MELDET_NICHT);
      const gemessen = empfaenger.meldungen.slice(0, GESUND_MELDUNGEN);
      const anDieAdresse = gemessen.every(({ pfad }) => pfad === MELDE_PFAD);
      assert.equal(anDieAdresse, true, "Lebenszeichen: Meldung ging an einen anderen Pfad");
      const spanne = gemessen.at(-1).zeitMs - gemessen[0].zeitMs;
      assert.ok(
        spanne >= MESS_MINDESTSPANNE_MS,
        `Mehr als eine Meldung je Takt: Spanne ${spanne} ms`,
      );
      assert.equal(lebenszeichenZeilen(dienst).length, 0, WARNUNG_TROTZ_ERFOLG);
    },
  );
});

test("Lebenszeichen: eine Antwort 204 ohne Inhalt gilt als gelungen und ergibt keine Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OHNE_INHALT), umgebung: { ...SCHNELLER_TAKT, ...datenbank } },
    async (dienst, empfaenger) => {
      const genug = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= GESUND_MELDUNGEN);
      assert.equal(genug, true, MELDET_NICHT);
      assert.equal(lebenszeichenZeilen(dienst).length, 0, WARNUNG_TROTZ_ERFOLG);
    },
  );
});

test("Lebenszeichen: Antwort 500 ergibt je Meldung einen Logeintrag ohne Adresse, keine Wiederholung, der Takt läuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_FEHLER), umgebung: { ...TAKT_LAENGER_ALS_NACHLAUF, ...datenbank } },
    async (dienst, empfaenger) => {
      await assertZeilen(t, dienst, { teil: "HTTP 500", anzahl: 2 });
      assert.equal(
        empfaenger.meldungen.length,
        2,
        "Lebenszeichen: gescheiterte Meldung wurde wiederholt",
      );
      const abstand = empfaenger.meldungen[1].zeitMs - empfaenger.meldungen[0].zeitMs;
      assert.ok(
        abstand >= NACHLAUF_MINDESTABSTAND_MS,
        `Lebenszeichen: Meldung nach ${abstand} ms wiederholt statt erst mit dem nächsten Takt`,
      );
      assert.equal(lebenszeichenZeilen(dienst).length, 2, EIN_EINTRAG_JE_MELDUNG);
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
      assert.equal(
        empfaenger.meldungen.length,
        1,
        "Lebenszeichen: der Abbruch kam erst mit dem nächsten Takt",
      );
      await assertZeilen(t, dienst, { teil: "TimeoutError" });
      assert.equal(lebenszeichenZeilen(dienst).length, 1, EIN_EINTRAG_JE_MELDUNG);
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

test("[NIE2] eine leere Adresse und eine aus lauter Leerzeichen schalten den Takt aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  for (const adresse of ["", "   "]) {
    await mitLebenszeichenDienstAufPostgres({ HERZSCHLAG_URL: adresse, ...SCHNELLER_TAKT, ...datenbank }, async (dienst) => {
      const kontrolle = { HERZSCHLAG_URL: IN_ANFUEHRUNGSZEICHEN, ...SCHNELLER_TAKT, ...datenbank };
      await mitLebenszeichenDienstAufPostgres(kontrolle, (taktgeber) =>
        assertZeilen(t, taktgeber, { teil: JEDE_ZEILE, anzahl: MELDUNGEN_OHNE_AUFHALTEN }),
      );
      assert.equal(
        lebenszeichenZeilen(dienst).length,
        0,
        "Lebenszeichen: Meldeversuch ohne Adresse",
      );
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
      HERZSCHLAG_FRIST_MS: LANGE_FRIST_MS,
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

test("[NIE5] mit dem Standardtakt geht beim Start keine Meldung hinaus, mit kurzem Takt an dieselbe Adresse schon", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitEmpfaenger(antwortetMit(HTTP_OK), async (empfaenger) => {
    const adresse = { HERZSCHLAG_URL: empfaenger.adresse, ...datenbank };
    await mitEmpfaenger(antwortetMit(HTTP_OK), async (taktgeber) => {
      await mitLebenszeichenDienstAufPostgres(adresse, async (dienst) => {
        const schnell = { HERZSCHLAG_URL: taktgeber.adresse, ...SCHNELLER_TAKT, ...datenbank };
        await mitLebenszeichenDienstAufPostgres(schnell, async (schneller) => {
          const getaktet = await wirdWahr(t, quellenVon(schneller, taktgeber.ereignisse), () => taktgeber.meldungen.length >= MELDUNGEN_OHNE_AUFHALTEN);
          assert.equal(getaktet, true, STILLE_OHNE_BELEG);
        });
        assert.equal(empfaenger.meldungen.length, 0, "Lebenszeichen: Meldung beim Start");
        assert.equal(lebenszeichenZeilen(dienst).length, 0, "Lebenszeichen: Meldeversuch beim Start");
      });
    });
    await mitLebenszeichenDienstAufPostgres({ ...adresse, ...SCHNELLER_TAKT }, async (dienst) => {
      const gemeldet = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= 1);
      assert.equal(gemeldet, true, STILLE_OHNE_BELEG);
    });
  });
});

test("[NIE5] die erste Meldung kommt nach einem vollen Takt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenbank = await datenbankUmgebung(t);
  if (!datenbank) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OK), umgebung: { HERZSCHLAG_TAKT_MS: String(ERSTER_TAKT_MS), ...datenbank } },
    async (dienst, empfaenger) => {
      const dienstBereitMs = performance.now();
      const gemeldet = await wirdWahr(t, quellenVon(dienst, empfaenger.ereignisse), () => empfaenger.meldungen.length >= 1);
      assert.equal(gemeldet, true, "Lebenszeichen: nach einem vollen Takt kam keine erste Meldung");
      const abstand = empfaenger.meldungen[0].zeitMs - dienstBereitMs;
      assert.ok(abstand >= ERSTER_TAKT_MINDESTABSTAND_MS, `Erste Meldung schon nach ${abstand} ms`);
    },
  );
});
