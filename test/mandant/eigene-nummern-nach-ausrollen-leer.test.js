import assert from "node:assert/strict";
import { test } from "node:test";

import { datenbankVorDemAusrollen } from "../gemeinsam/datenbank-vor-dem-ausrollen.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { legeMandantAn, legeNummernAn, makePgStore } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const LETZTE_MIGRATION_DAVOR = 20261227191420;
const EINGETIPPT_ANNA = "+4915112345678";
const EINGETIPPT_BEN = "+436641234567";
const PER_ANRUF_BESTAETIGT = "+4915187654321";

async function datenbankMitEingetipptenNummern(t) {
  const db = await datenbankVorDemAusrollen(t, LETZTE_MIGRATION_DAVOR);
  await legeMandantAn(db, "anna", { ownerName: "Anna Berg", country: "DE", privateNumber: EINGETIPPT_ANNA });
  await legeMandantAn(db, "ben", { ownerName: "Ben Tal", country: "AT", privateNumber: EINGETIPPT_BEN });
  await legeNummernAn(db, {
    numbers: [
      { id: "num_anna", tenantId: "anna", e164: "+4930111111", status: "active" },
      { id: "num_ben", tenantId: "ben", e164: "+431222222", status: "active" },
    ],
  });
  return db;
}

async function hermesStarten(db) {
  const speicher = makePgStore({
    withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  });
  await speicher.init();
  return speicher;
}

const KUNDEN_SQL = `SELECT t.id, t.owner_name, t.country, t.private_number, n.e164 AS hermes_nummer
  FROM tenant t JOIN number n ON n.tenant_id = t.id WHERE t.id IN ('anna', 'ben') ORDER BY t.id`;
const kunden = async (db) => (await db.query(KUNDEN_SQL)).rows.map((zeile) => ({ ...zeile }));

test("Nach dem Ausrollen ist bei keinem Kunden mehr eine eingetippte eigene Nummer gespeichert, Name, Land und Hermes-Nummer bleiben", GRENZE, async (t) => {
  const db = await datenbankMitEingetipptenNummern(t);

  await hermesStarten(db);

  assert.deepEqual(await kunden(db), [
    { id: "anna", owner_name: "Anna Berg", country: "DE", private_number: null, hermes_nummer: "+4930111111" },
    { id: "ben", owner_name: "Ben Tal", country: "AT", private_number: null, hermes_nummer: "+431222222" },
  ]);
});

test("Verbindet ein Kunde nach dem Ausrollen sein Handy per Anruf, bleibt die Nummer auch nach dem nächsten Neustart gespeichert", GRENZE, async (t) => {
  const db = await datenbankMitEingetipptenNummern(t);
  const speicher = await hermesStarten(db);
  await eigeneNummerVerbinden(speicher, "anna", PER_ANRUF_BESTAETIGT);

  const nachNeustart = await hermesStarten(db);

  assert.equal((await nachNeustart.kunde("anna")).privateNumber, PER_ANRUF_BESTAETIGT);
});
