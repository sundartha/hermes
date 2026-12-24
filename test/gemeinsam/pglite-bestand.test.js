import assert from "node:assert/strict";
import { test } from "node:test";

import { demoCalendar } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID, neueHermesDatenbank } from "../pg-helpers.js";
import { leseBestand, saeeBestand } from "./pglite-bestand.js";

const ANRUF = Object.freeze({
  id: "call_frist_abfrage",
  tenantId: BOOTSTRAP_TENANT_ID,
  direction: "outbound",
  from: "+15005550006",
  to: "+4915112345678",
  goal: "Testziel",
  language: "de",
  maxDurationS: 60,
  status: "active",
  startedAt: "2026-09-15T08:00:00.000Z",
});
const FRIST_ABFRAGE = "2026-09-15T08:05:00.000Z";
const TERMIN = Object.freeze({
  id: "ev_eigener_termin",
  title: "Eigener Termin",
  start: "2026-09-16T09:00:00.000Z",
  end: "2026-09-16T09:30:00.000Z",
});

const BEREICHE = Object.freeze([
  "actionItems",
  "calendar",
  "callCostEvidence",
  "calls",
  "notifications",
  "numbers",
  "outageAlerts",
  "profiles",
  "provisioningJobs",
  "settings",
  "tenants",
  "usage",
]);

async function gelesen(db) {
  return leseBestand(db);
}

test("Bestand mit dem Standardkalender wird gesät und wertgleich gelesen", async () => {
  const db = await neueHermesDatenbank();
  const kalender = { [BOOTSTRAP_TENANT_ID]: demoCalendar() };
  await saeeBestand(db, { calendar: kalender });
  assert.deepEqual((await gelesen(db)).calendar, kalender);
});

test("ein eigener Termin steht nach dem Säen neben den Standardterminen", async () => {
  const db = await neueHermesDatenbank();
  const standard = demoCalendar();
  await saeeBestand(db, { calendar: { [BOOTSTRAP_TENANT_ID]: [...standard, TERMIN] } });
  const termine = (await gelesen(db)).calendar[BOOTSTRAP_TENANT_ID];
  assert.deepEqual(termine.find((termin) => termin.id === TERMIN.id), TERMIN);
  assert.equal(termine.length, standard.length + 1);
});

test("fristAbfrageAt eines Anrufs wird gesät und wertgleich gelesen", async () => {
  const db = await neueHermesDatenbank();
  await saeeBestand(db, { calls: [{ ...ANRUF, fristAbfrageAt: FRIST_ABFRAGE }] });
  const [anruf] = (await gelesen(db)).calls;
  assert.equal(anruf.fristAbfrageAt, FRIST_ABFRAGE);
});

test("ein Termin mit einem Feld ohne Spalte wird benannt abgelehnt", async () => {
  const db = await neueHermesDatenbank();
  const meldung = /calendar\.owner\.0\.ort hat keine Spalte in calendar_event/;
  await assert.rejects(saeeBestand(db, { calendar: { [BOOTSTRAP_TENANT_ID]: [{ ...TERMIN, ort: "Büro" }] } }), meldung);
});

test("ein Anruf ohne fristAbfrageAt bleibt ohne Frist", async () => {
  const db = await neueHermesDatenbank();
  await saeeBestand(db, { calls: [ANRUF] });
  const [anruf] = (await gelesen(db)).calls;
  assert.equal(anruf.fristAbfrageAt, undefined);
});

test("ein Termin für einen unbekannten Mandanten wird abgelehnt", async () => {
  const db = await neueHermesDatenbank();
  await assert.rejects(saeeBestand(db, { calendar: { tenant_unbekannt: [TERMIN] } }), /calendar_event/);
});

test("Lesen des Bestands sieht alle Mandanten und lässt Daten, Rolle und Mandant der Sitzung unverändert", async () => {
  const db = await neueHermesDatenbank();
  await saeeBestand(db, { calls: [ANRUF] });
  await db.exec("UPDATE tenant SET kyc_level = NULL; SET ROLE pg_monitor; SET app.current_tenant = 'mandant-a'; SET statement_timeout = '61s'");
  const bestand = await leseBestand(db);
  assert.deepEqual(bestand.calls.map(({ id }) => id), [ANRUF.id]);
  const sitzung = await db.query("SELECT current_user::text AS rolle, current_setting('app.current_tenant') AS mandant, current_setting('statement_timeout') AS frist");
  assert.deepEqual(sitzung.rows, [{ rolle: "pg_monitor", mandant: "mandant-a", frist: "61s" }]);
  await db.exec("RESET ROLE");
  const { rows } = await db.query("SELECT DISTINCT kyc_level FROM tenant");
  assert.deepEqual(rows, [{ kyc_level: null }]);
});

test("Lesen des Bestands liefert jeden Bereich aus der Datenbank, auch die leeren, und sonst nichts", async () => {
  const db = await neueHermesDatenbank();
  assert.deepEqual(Object.keys(await gelesen(db)).sort(), BEREICHE);
});
