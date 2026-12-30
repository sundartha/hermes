import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { HERMES, legeAnmeldungAn, legeDatenbankAn, migrationsordnerOhne, starte, waehrendDieMigrationWartet } from "../gemeinsam/migration-im-betrieb.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ohnePostgresServer, starteServer } from "../last/lastdatenbank-welt.js";

const KUNDENREGEL_DATEI = /_kundenregel\.sql$/;
const TABELLEN = ["anruf_frist", "kundenmail", "leitung_auflegen", "profile", "zusammenfassung_uebersetzt"];

const vorigerStand = () => migrationsordnerOhne((datei) => KUNDENREGEL_DATEI.test(datei));
const ohneServer = ohnePostgresServer();
let server;

before(async () => {
  if (ohneServer) return;
  server = await starteServer();
  await legeAnmeldungAn(server, HERMES, "CREATEROLE");
  await starte(await legeDatenbankAn(server, "stand_davor"), vorigerStand());
});
after(() => server?.stoppe());

async function liesAlleAusser(verbindung, geschrieben) {
  for (const tabelle of TABELLEN) if (tabelle !== geschrieben) await verbindung.query(`SELECT count(*) FROM ${tabelle}`);
}

for (const tabelle of TABELLEN)
  test(`Schreibt Hermes in ${tabelle}, während die neue Fassung dort die Kundenregel einführt, kann es die vier anderen Tabellen weiter lesen, und das Ausrollen gelingt`, { skip: ohneServer }, async () => {
    const datenbank = `im_betrieb_${tabelle}`;
    const adresse = await legeDatenbankAn(server, datenbank, { vorlage: "stand_davor" });

    const ergebnis = await waehrendDieMigrationWartet(server, {
      datenbank,
      adresse,
      mandant: "kunde-a",
      zuerst: `DELETE FROM ${tabelle} WHERE tenant_id = 'ohne-treffer'`,
      wartetAuf: tabelle,
      danach: (verbindung) => liesAlleAusser(verbindung, tabelle),
    });

    assert.deepEqual(ergebnis, { hermes: "gelungen", migration: "gelungen" });
  });

test("Rollt der Betreiber auf die vorige Fassung zurück, startet sie, und die Datenbank zeigt ein Profil weiter nur seinem Kunden", { skip: ohneServer }, async () => {
  const adresse = await legeDatenbankAn(server, "rueckweg", { vorlage: "stand_davor" });
  await starte(adresse);

  await starte(adresse, vorigerStand());

  const sichtbar = await mitVerbindung(adresse, async (verbindung) => {
    const profile = async (kunde) => {
      await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
      return (await verbindung.query("SELECT tenant_id FROM profile")).rows.map((zeile) => zeile.tenant_id);
    };
    await profile("kunde-a");
    await verbindung.query("INSERT INTO profile (tenant_id, data) VALUES ('kunde-a', '{}')");
    return { eigener: await profile("kunde-a"), fremder: await profile("kunde-b") };
  });
  assert.deepEqual(sichtbar, { eigener: ["kunde-a"], fremder: [] });
});
