import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;

test(
  "Fällt die Zeitplan-Abfrage aus, antwortet /healthz des laufenden Servers weiter mit 200 und nennt alle Zeitpläne als überfällig",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, { QUEUE_BACKEND: "pgboss" });
    t.after(() => srv.stop());
    const ausfuehren = (sql) => mitVerbindung(db.adresse, (verbindung) => verbindung.query(sql));
    const { rows } = await ausfuehren("SELECT count(*)::int AS anzahl FROM pgboss.schedule");
    const anzahl = rows[0].anzahl;
    assert.ok(anzahl > 0, "Vorbedingung: der Server hat Zeitpläne angemeldet");

    await ausfuehren("ALTER SCHEMA pgboss RENAME TO pgboss_weg");
    const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(antwort.status, HTTP_OK);
    assert.equal((await antwort.json()).zeitplaeneUeberfaellig, anzahl);
  },
);
