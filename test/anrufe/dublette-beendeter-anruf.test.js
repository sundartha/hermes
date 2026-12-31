import assert from "node:assert/strict";
import { test } from "node:test";

import {
  mitZweiHermesAufPostgres,
  neueAnrufe,
  postgresVorhanden,
  rufeAnMit,
} from "./hermes-mit-postgres.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZWEIMAL = 2;
const BEENDET_SQL = `UPDATE call SET status = 'completed' WHERE id = $1`;
const ABGEHOBEN_SQL = `UPDATE call SET answered_at = '2026-11-22T18:50:00.000Z' WHERE id = $1`;

test("DUBLETTE-1: ein Anruf, den eine andere Instanz beendet hat, blockiert keinen neuen Anruf an dieselbe Nummer", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  await mitZweiHermesAufPostgres(t, {}, async ({ a, sql, anbieter }) => {
    const to = ziel();
    const erster = await (await rufeAnMit(a, { to })).json();
    await sql(BEENDET_SQL, [erster.callId]);
    const antwort = await rufeAnMit(a, { to });
    assert.equal(antwort.status, HTTP_OK);
    const zweiter = await antwort.json();
    assert.equal(zweiter.deduplicated, false);
    assert.notEqual(zweiter.callId, erster.callId);
    assert.equal(zweiter.status, "dialing");
    assert.equal(anbieter.starts().length, ZWEIMAL);
  });
});

test("DUBLETTE-3: ruft der Kunde über eine andere Instanz dieselbe Nummer noch einmal an, bekommt er den laufenden Anruf mit seinem echten Stand, und niemand wird zweimal gewählt", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { ziel } = neueAnrufe();
  await mitZweiHermesAufPostgres(t, {}, async ({ a, b, sql, anbieter }) => {
    const to = ziel();
    const erster = await (await rufeAnMit(a, { to })).json();
    assert.equal(erster.status, "dialing");
    await sql(ABGEHOBEN_SQL, [erster.callId]);
    const zweiter = await (await rufeAnMit(b, { to })).json();
    assert.equal(zweiter.deduplicated, true);
    assert.equal(zweiter.callId, erster.callId);
    assert.equal(zweiter.status, "in_progress");
    assert.equal(anbieter.starts().length, 1, "gewählt wird nur einmal");
  });
});

test("Lassen sich die laufenden Anrufe eines Kunden nicht lesen, meldet Hermes den Fehler, statt mit null laufenden Anrufen zu rechnen", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const datenbank = { erreichbar: true };
  const store = makePgStore({
    withClient: async (arbeit) => {
      if (!datenbank.erreichbar) throw new Error("Datenbank nicht erreichbar");
      return arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) });
    },
  });
  await store.init();
  datenbank.erreichbar = false;
  await assert.rejects(store.activeCallsForSql("t_dublette_beendet"), /Datenbank nicht erreichbar/);
});
