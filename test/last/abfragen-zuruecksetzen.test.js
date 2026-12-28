import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { verbunden } from "./bestand-welt.js";
import { adresseMitTls, KENNWORT, ohnePostgresServer, ROLLE, starteServer } from "./lastdatenbank-welt.js";
import { K6_GESTARTET, maengel, starteLauf } from "./staging-welt.js";

const NORMALE = "hermes_staging";
const LASTDATENBANK = "hermes_last";
const RUECKSETZEN = "FUNCTION pg_stat_statements_reset(oid, oid, bigint)";

const ohneServer = ohnePostgresServer();
const aufStaging = (name, arbeit) => test(name, { skip: ohneServer }, arbeit);

let server;
const verwalte = (sql, datenbank) => mitVerbindung(server.verwaltung(datenbank), (verbindung) => verbindung.query(sql));

before(async () => {
  if (ohneServer) return;
  server = await starteServer();
  await verwalte(`CREATE ROLE "${ROLLE}" LOGIN PASSWORD '${KENNWORT}' IN ROLE pg_read_all_stats`);
});
after(() => server?.stoppe());

async function stelleDatenbankenNeuHin() {
  for (const datenbank of [NORMALE, LASTDATENBANK]) {
    await verwalte(`DROP DATABASE IF EXISTS ${datenbank} WITH (FORCE)`);
    await verwalte(`CREATE DATABASE ${datenbank} OWNER "${ROLLE}"`);
    await verwalte("CREATE EXTENSION pg_stat_statements", datenbank);
  }
}

const erlaubeRuecksetzenInDerNormalen = () => verwalte(`GRANT EXECUTE ON ${RUECKSETZEN} TO "${ROLLE}"`, NORMALE);

async function frageZweimalAb(datenbank) {
  await mitVerbindung(adresseMitTls(server, datenbank), async (verbindung) => {
    await verbindung.query("SELECT 1 AS vor_dem_lauf");
    await verbindung.query("SELECT 1 AS vor_dem_lauf");
  });
}

async function aufrufeVorDemLauf(datenbank) {
  const { rows } = await verwalte(
    `SELECT coalesce(sum(calls), 0)::int AS aufrufe FROM pg_stat_statements
     WHERE dbid = (SELECT oid FROM pg_database WHERE datname = '${datenbank}') AND query LIKE '%AS vor_dem_lauf'`,
    NORMALE,
  );
  return rows[0].aufrufe;
}

async function oeffneDatenbank(adresse) {
  const verbindung = await verbunden(adresse);
  return { abfrage: (text, werte) => verbindung.query(text, werte), schliessen: () => verbindung.end() };
}

const starteAufStaging = (t, beiK6) => starteLauf(t, { art: "grenzen", umgebung: { STAGING_DATENBANK_URL: adresseMitTls(server, NORMALE) }, oeffneDatenbank, beiK6 });

async function endetVorK6(t) {
  const { k6, meldung } = await starteAufStaging(t);
  assert.deepEqual(k6, [], "k6 startet nicht");
  for (const geheim of [adresseMitTls(server, NORMALE), adresseMitTls(server, LASTDATENBANK), "localhost", ROLLE, encodeURIComponent(ROLLE), KENNWORT, encodeURIComponent(KENNWORT)]) {
    assert.ok(!meldung.includes(geheim), `„${geheim}“ steht in: ${meldung}`);
  }
  return maengel(meldung);
}

aufStaging("Lastlauf gegen Staging: darf die Rolle die Abfragestatistik nur in der normalen Datenbank zurücksetzen, startet k6 mit leerer Statistik von hermes_last, und die der normalen Datenbank bleibt stehen", async (t) => {
  await stelleDatenbankenNeuHin();
  await erlaubeRuecksetzenInDerNormalen();
  await frageZweimalAb(NORMALE);
  await frageZweimalAb(LASTDATENBANK);
  assert.deepEqual([await aufrufeVorDemLauf(NORMALE), await aufrufeVorDemLauf(LASTDATENBANK)], [2, 2], "vor dem Lauf stehen beide Abfragen in der Statistik");

  let beimStart;
  const { meldung } = await starteAufStaging(t, async () => {
    beimStart = { normale: await aufrufeVorDemLauf(NORMALE), hermesLast: await aufrufeVorDemLauf(LASTDATENBANK) };
  });

  assert.equal(meldung, K6_GESTARTET.message, "der Lauf kommt bis zum Start von k6");
  assert.deepEqual(beimStart, { normale: 2, hermesLast: 0 });
});

aufStaging("Lastlauf gegen Staging: darf die Rolle die Abfragestatistik auch in der normalen Datenbank nicht zurücksetzen, startet k6 nicht, und die Meldung sagt, dass das Recht dort fehlt", async (t) => {
  await stelleDatenbankenNeuHin();

  const [{ grund, satz }, ...weitere] = await endetVorK6(t);

  assert.equal(grund, "abfragen_ruecksetzrecht_fehlt");
  assert.match(satz, /normalen Staging-Datenbank/);
  assert.deepEqual(weitere, []);
});

aufStaging("Lastlauf gegen Staging: fehlt pg_stat_statements in der normalen Datenbank, startet k6 nicht, und die Meldung nennt die fehlende Erweiterung", async (t) => {
  await stelleDatenbankenNeuHin();
  await verwalte("DROP EXTENSION pg_stat_statements", NORMALE);

  const gemeldet = await endetVorK6(t);

  assert.deepEqual(gemeldet.map(({ grund }) => grund), ["abfragen_erweiterung_fehlt"]);
});
