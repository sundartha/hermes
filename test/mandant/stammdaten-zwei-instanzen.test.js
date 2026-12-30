import { test } from "node:test";
import assert from "node:assert/strict";

import { speicherBereiche } from "../../src/store/eingang.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const STAMMDATEN_SQL = `SELECT owner_name, first_name, country, timezone, private_number FROM tenant WHERE id = $1`;
const EIGENE_NUMMER = "+4915123456789";
const ZWEITE_NUMMER = "+4915198765432";

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await testdatenbankAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

async function zweiInstanzen(vorQuery) {
  laufendeNummer += 1;
  const tenant = `t_stamm_${laufendeNummer}`;
  await gemeinsam.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [tenant]);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQuery));
  return { a, b, tenant };
}

const zeile = async (tenantId) => (await gemeinsam.query(STAMMDATEN_SQL, [tenantId])).rows[0];
const zeilenfassung = async (tenantId) => (await gemeinsam.query("SELECT xmin::text AS fassung, tenant.* FROM tenant WHERE id = $1", [tenantId])).rows[0];
const nameSetzen = (speicher, tenantId) =>
  speicherBereiche(speicher).mandantProfil.identitaetSetzen(tenantId, { firstName: "Ada", lastName: "Lovelace" });

const stammdatenVon = async (speicher, tenantId) => {
  const { ownerName, firstName, country, timezone, privateNumber } = await speicher.kunde(tenantId);
  return { ownerName, firstName, country, timezone, privateNumber };
};

test("Kriterium 1: Name von A und eigene Nummer von B stehen beide in der Zeile und im Leseweg beider Instanzen", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await nameSetzen(a, tenant);
  await eigeneNummerVerbinden(b, tenant, EIGENE_NUMMER);

  const stand = await zeile(tenant);
  assert.equal(stand.owner_name, "Ada Lovelace");
  assert.equal(stand.first_name, "Ada");
  assert.equal(stand.private_number, EIGENE_NUMMER);
  for (const speicher of [a, b]) {
    const gelesen = await speicher.kunde(tenant);
    assert.equal(gelesen.ownerName, "Ada Lovelace");
    assert.equal(gelesen.privateNumber, EIGENE_NUMMER);
  }
});

test("Kriterium 2: Name, Land, Zeitzone und Nummer, die A geschrieben hat, stehen in der Zeile und im Leseweg von B", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await nameSetzen(a, tenant);
  await a.setTenantGeo(tenant, { country: "DE", timezone: "Europe/Vienna" });
  await eigeneNummerVerbinden(a, tenant, EIGENE_NUMMER);

  assert.deepEqual(await zeile(tenant), {
    owner_name: "Ada Lovelace",
    first_name: "Ada",
    country: "DE",
    timezone: "Europe/Vienna",
    private_number: EIGENE_NUMMER,
  });
  assert.deepEqual(await stammdatenVon(b, tenant), {
    ownerName: "Ada Lovelace",
    firstName: "Ada",
    country: "DE",
    timezone: "Europe/Vienna",
    privateNumber: EIGENE_NUMMER,
  });
});

test("Kriterium 2: das Löschen der eigenen Nummer durch A steht in der Zeile und im Leseweg von B", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await eigeneNummerVerbinden(a, tenant, EIGENE_NUMMER);
  assert.equal((await b.kunde(tenant)).privateNumber, EIGENE_NUMMER);

  await a.privateNummerLoeschen(tenant);

  assert.equal((await zeile(tenant)).private_number, null);
  assert.equal((await b.kunde(tenant)).privateNumber, null);
});

test("Kriterium 2: ein Teil-Patch der Geodaten ändert nur die genannten Spalten", async () => {
  const { a, tenant } = await zweiInstanzen();
  await a.setTenantGeo(tenant, { country: "AT", timezone: "Europe/Vienna" });

  await a.setTenantGeo(tenant, { timezone: "Europe/Berlin" });

  const stand = await zeile(tenant);
  assert.equal(stand.timezone, "Europe/Berlin");
  assert.equal(stand.country, "AT");
});

test("Kriterium 2: eine zweite Nummer von A ersetzt die Nummer von B in der Zeile und im Leseweg von B", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await eigeneNummerVerbinden(b, tenant, EIGENE_NUMMER);

  await eigeneNummerVerbinden(a, tenant, ZWEITE_NUMMER);

  assert.equal((await zeile(tenant)).private_number, ZWEITE_NUMMER);
  assert.equal((await b.kunde(tenant)).privateNumber, ZWEITE_NUMMER);
});

const SCHREIBWEGE = [
  ["Name", /^\s*UPDATE\s+tenant\b[\s\S]*\bowner_name\b/i, (speicher, tenant) => nameSetzen(speicher, tenant)],
  ["Geodaten", /^\s*UPDATE\s+tenant\b[\s\S]*\bcountry\b/i, (speicher, tenant) => speicher.setTenantGeo(tenant, { country: "AT" })],
  ["eigene Nummer", /^\s*UPDATE\s+tenant\b[\s\S]*\bprivate_number\b/i, (speicher, tenant) => eigeneNummerVerbinden(speicher, tenant, EIGENE_NUMMER)],
];

for (const [name, muster, setzen] of SCHREIBWEGE) {
  test(`Kriterium 3: scheitert das Schreiben von ${name}, bekommt der Aufrufer den Fehler und die Zeile bleibt unverändert`, async (t) => {
    const zustand = { kaputt: false };
    const { b, tenant } = await zweiInstanzen((text) => {
      if (zustand.kaputt && muster.test(text)) throw new Error("Datenbank weg");
    });
    t.mock.method(console, "error", () => {});
    const vorher = await zeile(tenant);

    zustand.kaputt = true;
    await assert.rejects(async () => setzen(b, tenant), /Datenbank weg/);
    zustand.kaputt = false;

    assert.deepEqual(await zeile(tenant), vorher);
  });
}

test("Kriterium 2: ein leerer Geodaten-Patch schreibt nichts und meldet keinen Fehler", async (t) => {
  const { a, tenant } = await zweiInstanzen();
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  await a.setTenantGeo(tenant, {});

  assert.equal(fehlerausgabe.mock.calls.length, 0);
  assert.equal((await zeile(tenant)).country, "DE");
});

test("Kriterium 2: ein schon gesetzter Name bleibt bei der nächsten Anmeldung mit anderem Namen stehen", async (t) => {
  const { a, tenant } = await zweiInstanzen();
  await nameSetzen(a, tenant);
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const vorher = await zeilenfassung(tenant);

  await speicherBereiche(a).mandantProfil.identitaetSetzen(tenant, { firstName: "Neu", lastName: "Name" });

  assert.deepEqual(await zeilenfassung(tenant), vorher, "die Kundenzeile wird nicht neu geschrieben");
  assert.equal(fehlerausgabe.mock.calls.length, 0);
  assert.equal((await zeile(tenant)).owner_name, "Ada Lovelace");
});

test("Kriterium 2: das Löschen der Mandantendaten entfernt die eigene Nummer auch aus der Zeile", async () => {
  const { a, tenant } = await zweiInstanzen();
  await eigeneNummerVerbinden(a, tenant, EIGENE_NUMMER);

  const entfernt = await a.eraseTenantData(tenant);

  assert.equal(entfernt.privateNumber, 1);
  assert.equal((await zeile(tenant)).private_number, null);
});

test("Kriterium 2: ein Patch mit nur der Zeitzone lässt das Land stehen, das eine andere Instanz gesetzt hat", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await b.setTenantGeo(tenant, { country: "AT" });

  await a.setTenantGeo(tenant, { timezone: "Europe/Vienna" });

  const stand = await zeile(tenant);
  assert.equal(stand.country, "AT");
  assert.equal(stand.timezone, "Europe/Vienna");
  const gelesen = await b.kunde(tenant);
  assert.equal(gelesen.country, "AT");
  assert.equal(gelesen.timezone, "Europe/Vienna");
});

test("Kriterium 2: das Löschen von Mandantendaten auf einer Instanz ohne die Nummer entfernt die Nummer einer anderen Instanz und zählt sie", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await eigeneNummerVerbinden(b, tenant, EIGENE_NUMMER);

  const entfernt = await a.eraseTenantData(tenant);

  assert.equal(entfernt.privateNumber, 1);
  assert.equal((await zeile(tenant)).private_number, null);
});

test("Kriterium 2: das Löschen von Mandantendaten mit nur einem Anruf entfernt den Anruf und zählt ihn", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  const call = a.createCall({ direction: "outbound", to: "+4915100000001", goal: "Test", tenantId: tenant });
  await a.persistCall(call.id);
  assert.equal((await b.leseCall(call.id)).id, call.id);

  const entfernt = await a.eraseTenantData(tenant);

  assert.equal(entfernt.calls, 1);
  assert.equal(entfernt.actionItems, 0);
  assert.equal(await b.leseCall(call.id), null);
});

test("Kriterium 2: das Löschen von Mandantendaten ohne etwas zu entfernen zählt nichts und lässt die Kundenzeile unverändert", async () => {
  const { a, tenant } = await zweiInstanzen();
  const vorher = await zeilenfassung(tenant);

  const entfernt = await a.eraseTenantData(tenant);

  assert.equal(entfernt.calls, 0);
  assert.equal(entfernt.actionItems, 0);
  assert.equal(entfernt.privateNumber, 0);
  assert.deepEqual(await zeilenfassung(tenant), vorher, "die Kundenzeile wird nicht neu geschrieben");
});
