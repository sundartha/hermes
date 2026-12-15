import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;

async function healthz(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  return { status: antwort.status, koerper: await antwort.json() };
}

test(
  "Herzschlag-Boot: /healthz meldet nach dem Boot mit pgboss keinen überfälligen Zeitplan und danach genau einen, wenn die Zeitplan-Daten fehlen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, { QUEUE_BACKEND: "pgboss" });
    t.after(() => srv.stop());
    const gesund = await healthz(srv);
    assert.equal(gesund.status, HTTP_OK);
    assert.equal(gesund.koerper.zeitplaeneUeberfaellig, undefined);
    const { rows } = await mitVerbindung(db.adresse, (verbindung) =>
      verbindung.query("SELECT count(*)::int AS anzahl FROM pgboss.schedule"),
    );
    const anzahl = rows[0].anzahl;
    await mitVerbindung(db.adresse, (verbindung) => verbindung.query("DROP SCHEMA pgboss CASCADE"));
    const gestoert = await healthz(srv);
    assert.equal(gestoert.status, HTTP_OK);
    assert.equal(gestoert.koerper.zeitplaeneUeberfaellig, anzahl);
  },
);
