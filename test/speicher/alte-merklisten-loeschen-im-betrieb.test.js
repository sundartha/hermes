import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { HERMES, legeAnmeldungAn, legeDatenbankAn, migrationsordnerOhne, starte, waehrendDieMigrationWartet } from "../gemeinsam/migration-im-betrieb.js";
import { ohnePostgresServer, starteServer } from "../last/lastdatenbank-welt.js";

const KUNDE = "kunde-a";
const TRIGGER_DATEI = /_alte_trigger_[a-z_]+_loeschen\.sql$/;
const FUNKTIONEN_DATEI = /_alte_merklisten_funktionen_loeschen\.sql$/;
const TABELLEN_DATEI = /_alte_merklisten_tabellen_loeschen\.sql$/;
const FRIST_DATEI = /_alte_transkriptfrist_loeschen\.sql$/;
const TABELLEN = ["action_item", "anruf_ki_offen", "call", "notification", "number", "provisioning_job", "transcript_segment", "vorspann_zustand"];

const ANRUF_ANLEGEN = `INSERT INTO tenant (id, status) VALUES ('${KUNDE}', 'active');
  INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
    VALUES ('anruf-1', '${KUNDE}', 'token-1', 'outbound', 'completed', '2026-12-30T09:00:00.000Z', '2026-12-30T09:05:00.000Z');`;

const ohneServer = ohnePostgresServer();
let server;

const ordnerOhne = (...muster) => migrationsordnerOhne((datei) => muster.some((eines) => eines.test(datei)));

async function datenbankIm(stand, ordner) {
  const adresse = await legeDatenbankAn(server, stand);
  await starte(adresse, ordner);
  await mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
    await verbindung.query(ANRUF_ANLEGEN);
  });
  return adresse;
}

before(async () => {
  if (ohneServer) return;
  server = await starteServer();
  await legeAnmeldungAn(server, HERMES, "CREATEROLE");
  await datenbankIm("stand_davor", ordnerOhne(TRIGGER_DATEI, FUNKTIONEN_DATEI, TABELLEN_DATEI, FRIST_DATEI));
});
after(() => server?.stoppe());

async function liesAlleAusser(verbindung, geschrieben) {
  for (const tabelle of TABELLEN) if (tabelle !== geschrieben) await verbindung.query(`SELECT count(*) FROM ${tabelle}`);
}

for (const tabelle of TABELLEN)
  test(`Schreibt Hermes in ${tabelle}, während die neue Fassung die alten Trigger löscht, kann es die sieben anderen Tabellen weiter lesen, und das Ausrollen gelingt`, { skip: ohneServer }, async () => {
    const datenbank = `im_betrieb_${tabelle}`;
    const adresse = await legeDatenbankAn(server, datenbank, { vorlage: "stand_davor" });

    const ergebnis = await waehrendDieMigrationWartet(server, {
      datenbank,
      adresse,
      mandant: KUNDE,
      zuerst: `DELETE FROM ${tabelle} WHERE tenant_id = 'ohne-treffer'`,
      wartetAuf: tabelle,
      danach: (verbindung) => liesAlleAusser(verbindung, tabelle),
    });

    assert.deepEqual(ergebnis, { hermes: "gelungen", migration: "gelungen" });
  });

test("Löscht Hermes einen Anruf, während die neue Fassung die alten Tabellen löscht, gelingen beide, statt sich gegenseitig zu blockieren", { skip: ohneServer }, async () => {
  const datenbank = "anruf_wird_geloescht";
  const adresse = await datenbankIm(datenbank, ordnerOhne(TABELLEN_DATEI, FRIST_DATEI));

  const ergebnis = await waehrendDieMigrationWartet(server, {
    datenbank,
    adresse,
    mandant: KUNDE,
    zuerst: "SELECT id FROM call",
    wartetAuf: "call",
    danach: (verbindung) => verbindung.query("DELETE FROM call WHERE id = 'anruf-1'"),
  });

  assert.deepEqual(ergebnis, { hermes: "gelungen", migration: "gelungen" });
});
