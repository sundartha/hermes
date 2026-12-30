import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const WEITERE_ABRUFE = 9;

async function healthz(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  return { status: antwort.status, koerper: await antwort.json() };
}

test(
  "Herzschlag-Boot: am laufenden Server meldet /healthz bei gestörter Zeitplan-Abfrage alle Zeitpläne, nach der Störung sofort keinen mehr und fragt danach eine Minute lang nicht neu",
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
    const gestoert = await healthz(srv);
    assert.equal(gestoert.status, HTTP_OK);
    assert.equal(gestoert.koerper.zeitplaeneUeberfaellig, anzahl);

    await ausfuehren("ALTER SCHEMA pgboss_weg RENAME TO pgboss");
    const gesund = await healthz(srv);
    assert.equal(gesund.status, HTTP_OK);
    assert.equal(gesund.koerper.zeitplaeneUeberfaellig, undefined, "nach der Störung ist schon der nächste Abruf gesund");

    await ausfuehren("ALTER SCHEMA pgboss RENAME TO pgboss_weg");
    for (let abruf = 1; abruf <= WEITERE_ABRUFE; abruf++) {
      const gemerkt = await healthz(srv);
      assert.equal(gemerkt.status, HTTP_OK);
      assert.equal(gemerkt.koerper.zeitplaeneUeberfaellig, undefined, `Abruf ${abruf} nach dem gesunden nutzt dessen Ergebnis`);
    }
  },
);
