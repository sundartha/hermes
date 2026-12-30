import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const ZEITPLAENE = "SELECT name, cron FROM pgboss.schedule WHERE name = 'zeitplan_aufbewahrung' ORDER BY name";

test(
  "Zeitplan-Aufbewahrung: der Boot mit pgboss legt genau einen Zeitplan namens aufbewahrung mit Takt alle 6 Stunden an",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, { QUEUE_BACKEND: "pgboss" });
    t.after(() => srv.stop());
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
    const { rows } = await mitVerbindung(db.adresse, (verbindung) => verbindung.query(ZEITPLAENE));
    assert.deepEqual(rows, [{ name: "zeitplan_aufbewahrung", cron: "0 */6 * * *" }]);
  },
);

const LOESCHTAKT_MS = "60000";
const LOESCHTAKT_CRON = "*/1 * * * *";
const SWEEP_TAKT_MS = "7200000";
const SWEEP_TAKT_CRON = "0 */2 * * *";
const ANRUFKOSTEN_CRON = "*/1 * * * *";
const TRANSKRIPT_CRON = "*/1 * * * *";
const PREISLISTE_CRON = "0 */1 * * *";
const KUNDENKENNZAHLEN_CRON = "0 */1 * * *";
const NUMMERNPRUEFUNG_CRON = "0 */1 * * *";
const NUMMERNTAUSCH_CRON = "0 */24 * * *";

const SWEEP_NAMEN = [
  "number-month",
  "outage-recovery",
  "outage-selftest",
  "outage-hold-escalation",
  "price-drift",
  "vorspann-aufraeumen",
  "sprachminute-nachbuchen",
];

test(
  "Zeitplan-Sweep-Takt: der Boot mit pgboss legt die Sweep-Zeitpläne mit dem Takt der Konfiguration und die Zeitpläne anrufkosten und transkript mit Takt jede Minute, preisliste, kundenkennzahlen und nummern-elevenlabs mit Takt jede Stunde und nummerntausch mit Takt einmal am Tag an",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, {
      QUEUE_BACKEND: "pgboss",
      WEBHOOK_ZUSTELLUNG_LOESCHTAKT_MS: LOESCHTAKT_MS,
      COST_TRUING_SWEEP_INTERVAL_MS: SWEEP_TAKT_MS,
    });
    t.after(() => srv.stop());
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
    const { rows } = await mitVerbindung(db.adresse, (verbindung) =>
      verbindung.query("SELECT name, cron FROM pgboss.schedule ORDER BY name"),
    );
    const erwartet = SWEEP_NAMEN.map((name) => ({ name: `zeitplan_${name}`, cron: SWEEP_TAKT_CRON }));
    erwartet.push({ name: "zeitplan_webhook-zustellung", cron: LOESCHTAKT_CRON });
    erwartet.push({ name: "zeitplan_anrufkosten", cron: ANRUFKOSTEN_CRON });
    erwartet.push({ name: "zeitplan_transkript", cron: TRANSKRIPT_CRON });
    erwartet.push({ name: "zeitplan_preisliste", cron: PREISLISTE_CRON });
    erwartet.push({ name: "zeitplan_kundenkennzahlen", cron: KUNDENKENNZAHLEN_CRON });
    erwartet.push({ name: "zeitplan_nummern-elevenlabs", cron: NUMMERNPRUEFUNG_CRON });
    erwartet.push({ name: "zeitplan_nummerntausch", cron: NUMMERNTAUSCH_CRON });
    assert.deepEqual(
      rows.filter((zeile) => zeile.name !== "zeitplan_aufbewahrung"),
      erwartet.sort((a, b) => a.name.localeCompare(b.name)),
    );
  },
);
