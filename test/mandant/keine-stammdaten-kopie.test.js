import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const TENANT = "t_keine_stammdaten_kopie";
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";

function runnerFuer(db) {
  const client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function instanz(db) {
  const speicher = makePgStoreMitSperre(runnerFuer(db));
  await speicher.init();
  await speicher.drainFlushes();
  return speicher;
}

async function kundeAnlegen(db, tenantId) {
  await db.query(
    `INSERT INTO tenant (id, status, owner_name, first_name, country, timezone, private_number)
     VALUES ($1, 'active', 'Ada Lovelace', 'Ada', 'DE', 'Europe/Berlin', $2)`,
    [tenantId, NUMMER_ALT],
  );
}

test("Die Stammdaten eines Kunden, der nach dem Start dieser Instanz entstand, liefert kunde() aus der Kundenzeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const speicher = await instanz(db);
  await kundeAnlegen(db, TENANT);

  const kunde = await speicherBereiche(speicher).mandant.kunde(TENANT);
  assert.equal(kunde.ownerName, "Ada Lovelace");
  assert.equal(kunde.firstName, "Ada");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
  assert.equal(kunde.privateNumber, NUMMER_ALT);
});

test("Nach Änderungen über den Speicher stehen die neuen Stammdaten in der Kundenzeile", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const speicher = await instanz(db);
  await db.query(`INSERT INTO tenant (id, status, country, timezone) VALUES ($1, 'active', 'DE', 'Europe/Berlin')`, [TENANT]);
  const bereiche = speicherBereiche(speicher);

  await bereiche.konto.setPrivateNumber(TENANT, NUMMER_NEU);
  await speicher.setTenantGeo(TENANT, { country: "AT", timezone: "Europe/Vienna" });
  await bereiche.mandantProfil.identitaetSetzen(TENANT, { firstName: "Grace", lastName: "Hopper" });

  const kunde = await bereiche.mandant.kunde(TENANT);
  assert.equal(kunde.privateNumber, NUMMER_NEU);
  assert.equal(kunde.country, "AT");
  assert.equal(kunde.timezone, "Europe/Vienna");
  assert.equal(kunde.ownerName, "Grace Hopper");
});
