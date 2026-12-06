import assert from "node:assert/strict";
import { test } from "node:test";

import { echteDatenbank } from "./echtes-postgres.js";
import { MELDE_PFAD, antwortetMit, lebenszeichenZeilen, wirdWahr } from "./lebenszeichen-hilfe.mjs";
import { probeZaehltAlsJsonNutzer } from "../helpers/json-nutzung-probe.js";

const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const TAKT = { HERZSCHLAG_TAKT_MS: "100" };
const HILFE = "lebenszeichen-hilfe.mjs";
const NEUE_FASSUNGEN = ["mitLebenszeichenDienstAufPostgres", "mitGemeldetemDienstAufPostgres"];
const ALTE_FASSUNGEN = ["mitLebenszeichenDienst", "mitGemeldetemDienst"];
const MIGRATIONEN_SQL = "SELECT count(*)::int AS anzahl FROM schema_migrations";

async function neueFassung(name) {
  const { mitLebenszeichenDienstAufPostgres, mitGemeldetemDienstAufPostgres } = await import(
    "./lebenszeichen-hilfe.mjs"
  );
  const fassungen = { mitLebenszeichenDienstAufPostgres, mitGemeldetemDienstAufPostgres };
  assert.equal(typeof fassungen[name], "function", `${HILFE} bietet ${name} an, die Hermes auf Postgres startet`);
  return fassungen[name];
}

async function migrierteMigrationen(db) {
  const verbindung = await db.verbinden();
  const { rows } = await verbindung.query(MIGRATIONEN_SQL);
  return rows[0].anzahl;
}

test("Lebenszeichen auf echtem Postgres: die Attrappe antwortet 200, mindestens eine Meldung kommt auf dem Meldepfad an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mitGemeldetemDienstAufPostgres = await neueFassung("mitGemeldetemDienstAufPostgres");
  const db = await echteDatenbank(t);
  if (!db) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_OK), umgebung: { ...TAKT, DATABASE_URL: db.adresse } },
    async (dienst, empfaenger) => {
      const gemeldet = await wirdWahr(() => empfaenger.meldungen.some(({ pfad }) => pfad === MELDE_PFAD));
      assert.equal(gemeldet, true, "der Dienst auf Postgres meldet sich auf dem Meldepfad der Attrappe");
      assert.ok(await migrierteMigrationen(db) > 0, "Hermes hat die echte Datenbank aus DATABASE_URL migriert");
    },
  );
});

test("Lebenszeichen auf echtem Postgres: die Attrappe antwortet 500, das Log enthaelt eine Lebenszeichen-Zeile mit HTTP 500", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mitGemeldetemDienstAufPostgres = await neueFassung("mitGemeldetemDienstAufPostgres");
  const db = await echteDatenbank(t);
  if (!db) return;
  await mitGemeldetemDienstAufPostgres(
    { antworte: antwortetMit(HTTP_FEHLER), umgebung: { ...TAKT, DATABASE_URL: db.adresse } },
    async (dienst) => {
      const geloggt = await wirdWahr(() => lebenszeichenZeilen(dienst).some((zeile) => zeile.includes("HTTP 500")));
      assert.equal(geloggt, true, "die gescheiterte Meldung steht als Lebenszeichen-Zeile mit HTTP 500 im Log");
    },
  );
});

test("Lebenszeichen auf echtem Postgres: der Dienst ohne Empfaenger startet auf der Datenbank aus DATABASE_URL", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mitLebenszeichenDienstAufPostgres = await neueFassung("mitLebenszeichenDienstAufPostgres");
  const db = await echteDatenbank(t);
  if (!db) return;
  await mitLebenszeichenDienstAufPostgres({ DATABASE_URL: db.adresse }, async (dienst) => {
    assert.equal(dienst.child.exitCode, null, "der Dienst laeuft");
    assert.ok(await migrierteMigrationen(db) > 0, "Hermes hat die echte Datenbank aus DATABASE_URL migriert");
  });
});

test("Lebenszeichen-Hilfe: die Fassungen auf Postgres zaehlen fuer die JSON-Ratsche nicht als Nutzung, die alten weiter", async () => {
  for (const name of NEUE_FASSUNGEN) await neueFassung(name);
  assert.equal(probeZaehltAlsJsonNutzer(HILFE, NEUE_FASSUNGEN), false, "nur neue Fassungen: kein JSON-Nutzer");
  for (const name of ALTE_FASSUNGEN) {
    assert.equal(probeZaehltAlsJsonNutzer(HILFE, [name]), true, `${name} zaehlt weiter als JSON-Nutzer`);
  }
});
