import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const STAMMDATEN_FELDER = Object.freeze([
  "ownerName",
  "firstName",
  "country",
  "timezone",
  "privateNumber",
  "newsletterConsent",
  "newsletterConsentAt",
]);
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
    `INSERT INTO tenant (id, status, owner_name, first_name, country, timezone, private_number, newsletter_consent, newsletter_consent_at)
     VALUES ($1, 'active', 'Ada Lovelace', 'Ada', 'DE', 'Europe/Berlin', $2, true, now())`,
    [tenantId, NUMMER_ALT],
  );
}

async function datenbankMitKunde() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await kundeAnlegen(db, TENANT);
  return db;
}

function kopieVon(speicher, tenantId) {
  const objekt = speicher.load().tenants.find((t) => t.id === tenantId);
  assert.ok(objekt, `Kunde ${tenantId} fehlt in load().tenants`);
  return objekt;
}

function ohneStammdaten(objekt, wann) {
  const gefunden = STAMMDATEN_FELDER.filter((feld) => Object.hasOwn(objekt, feld));
  assert.deepEqual(gefunden, [], `${wann}: das Kunden-Objekt im Speicher trägt noch eine Kopie der Stammdaten`);
}

test("Kriterium 5c: nach dem Start trägt das Kunden-Objekt keine Stammdaten, kunde() liefert sie aus der Kundenzeile", async () => {
  const db = await datenbankMitKunde();

  const speicher = await instanz(db);

  ohneStammdaten(kopieVon(speicher, TENANT), "nach init()");
  const kunde = await speicherBereiche(speicher).mandant.kunde(TENANT);
  assert.equal(kunde.ownerName, "Ada Lovelace");
  assert.equal(kunde.firstName, "Ada");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
  assert.equal(kunde.privateNumber, NUMMER_ALT);
  assert.equal(kunde.newsletterConsent, true);
});

test("Kriterium 5c: nach Änderungen über den Speicher landen die neuen Stammdaten nur in der Kundenzeile, nicht im Kunden-Objekt", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`INSERT INTO tenant (id, status, country, timezone) VALUES ($1, 'active', 'DE', 'Europe/Berlin')`, [TENANT]);
  const speicher = await instanz(db);
  const bereiche = speicherBereiche(speicher);

  await bereiche.konto.setPrivateNumber(TENANT, NUMMER_NEU);
  await speicher.setTenantGeo(TENANT, { country: "AT", timezone: "Europe/Vienna" });
  await bereiche.newsletter.setNewsletterConsent(TENANT, true);
  await bereiche.mandantProfil.identitaetSetzen(TENANT, { firstName: "Grace", lastName: "Hopper" });

  ohneStammdaten(kopieVon(speicher, TENANT), "nach den Änderungen");
  const kunde = await bereiche.mandant.kunde(TENANT);
  assert.equal(kunde.privateNumber, NUMMER_NEU);
  assert.equal(kunde.country, "AT");
  assert.equal(kunde.timezone, "Europe/Vienna");
  assert.equal(kunde.newsletterConsent, true);
  assert.equal(kunde.ownerName, "Grace Hopper");
});

test("Kriterium 5c: ein nach dem Start nachgeladener Kunde trägt im Speicher keine Stammdaten", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const speicher = await instanz(db);
  await kundeAnlegen(db, TENANT);

  await speicher.ensureTenant(TENANT);

  ohneStammdaten(kopieVon(speicher, TENANT), "nach ensureTenant()");
  assert.equal((await speicherBereiche(speicher).mandant.kunde(TENANT)).privateNumber, NUMMER_ALT);
});
