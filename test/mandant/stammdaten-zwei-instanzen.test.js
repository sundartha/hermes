import { test } from "node:test";
import assert from "node:assert/strict";

import { speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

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

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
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

const LOESCHUNG_DER_ANRUFE = /DELETE FROM call WHERE tenant_id/;
const TRANSAKTIONSENDE = new Set(["COMMIT", "ROLLBACK"]);

function transaktionen(abfragen) {
  const liste = [];
  let offen = null;
  for (const text of abfragen) {
    if (text === "BEGIN") offen = [];
    else if (TRANSAKTIONSENDE.has(text) && offen) {
      liste.push(offen);
      offen = null;
    } else if (offen) offen.push(text);
  }
  return offen ? [...liste, offen] : liste;
}

const speicherTransaktionen = (abfragen) =>
  transaktionen(abfragen).filter((inhalt) => !inhalt.some((text) => LOESCHUNG_DER_ANRUFE.test(text))).length;

const zeile = async (tenantId) => (await gemeinsam.query(STAMMDATEN_SQL, [tenantId])).rows[0];
const zeilenfassung = async (tenantId) => (await gemeinsam.query("SELECT xmin::text AS fassung, tenant.* FROM tenant WHERE id = $1", [tenantId])).rows[0];
const nameSetzen = (speicher, tenantId) =>
  speicherBereiche(speicher).mandantProfil.identitaetSetzen(tenantId, { firstName: "Ada", lastName: "Lovelace" });

test("Kriterium 1: Name von A und eigene Nummer von B stehen nach den letzten Flushs beide in der Zeile", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await nameSetzen(a, tenant);
  await a.drainFlushes();
  await b.setPrivateNumber(tenant, EIGENE_NUMMER);
  await b.drainFlushes();
  a.save();
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();

  const stand = await zeile(tenant);
  assert.equal(stand.owner_name, "Ada Lovelace");
  assert.equal(stand.first_name, "Ada");
  assert.equal(stand.private_number, EIGENE_NUMMER);
});

test("Kriterium 2: ein letzter Flush einer veralteten Instanz setzt Name, Land, Zeitzone und Nummer nicht zurück", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await nameSetzen(a, tenant);
  await a.setTenantGeo(tenant, { country: "DE", timezone: "Europe/Vienna" });
  await a.setPrivateNumber(tenant, EIGENE_NUMMER);
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();

  assert.deepEqual(await zeile(tenant), {
    owner_name: "Ada Lovelace",
    first_name: "Ada",
    country: "DE",
    timezone: "Europe/Vienna",
    private_number: EIGENE_NUMMER,
  });
});

test("Kriterium 2: das Löschen der eigenen Nummer überlebt den letzten Flush einer veralteten Instanz", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await a.setPrivateNumber(tenant, EIGENE_NUMMER);
  await a.drainFlushes();

  await a.setPrivateNumber(tenant, null);
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();

  assert.equal((await zeile(tenant)).private_number, null);
});

test("Kriterium 2: ein Teil-Patch der Geodaten ändert nur die genannten Spalten", async () => {
  const { a, tenant } = await zweiInstanzen();
  await a.setTenantGeo(tenant, { country: "AT", timezone: "Europe/Vienna" });
  await a.drainFlushes();

  await a.setTenantGeo(tenant, { timezone: "Europe/Berlin" });
  await a.drainFlushes();

  const stand = await zeile(tenant);
  assert.equal(stand.timezone, "Europe/Berlin");
  assert.equal(stand.country, "AT");
});

test("Kriterium 2: eine zweite Nummer von A bleibt vor dem Flush von B bestehen", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await b.setPrivateNumber(tenant, EIGENE_NUMMER);
  await b.drainFlushes();

  await a.setPrivateNumber(tenant, ZWEITE_NUMMER);
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();

  assert.equal((await zeile(tenant)).private_number, ZWEITE_NUMMER);
});

const SCHREIBWEGE = [
  ["Name", /^\s*UPDATE\s+tenant\b[\s\S]*\bowner_name\b/i, (speicher, tenant) => nameSetzen(speicher, tenant)],
  ["Geodaten", /^\s*UPDATE\s+tenant\b[\s\S]*\bcountry\b/i, (speicher, tenant) => speicher.setTenantGeo(tenant, { country: "AT" })],
  ["eigene Nummer", /^\s*UPDATE\s+tenant\b[\s\S]*\bprivate_number\b/i, (speicher, tenant) => speicher.setPrivateNumber(tenant, EIGENE_NUMMER)],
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
    await b.drainFlushes();
    zustand.kaputt = false;

    assert.deepEqual(await zeile(tenant), vorher);
  });
}

test("Kriterium 2: ein leerer Geodaten-Patch schreibt nichts und meldet keinen Fehler", async (t) => {
  const { a, tenant } = await zweiInstanzen();
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  await a.setTenantGeo(tenant, {});
  await a.drainFlushes();

  assert.equal(fehlerausgabe.mock.calls.length, 0);
  assert.equal((await zeile(tenant)).country, "DE");
});

test("Kriterium 2: ein schon gesetzter Name bleibt bei der nächsten Anmeldung mit anderem Namen stehen", async (t) => {
  const { a, tenant } = await zweiInstanzen();
  await nameSetzen(a, tenant);
  await a.drainFlushes();
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const vorher = await zeilenfassung(tenant);

  await speicherBereiche(a).mandantProfil.identitaetSetzen(tenant, { firstName: "Neu", lastName: "Name" });
  await a.drainFlushes();

  assert.deepEqual(await zeilenfassung(tenant), vorher, "die Kundenzeile wird nicht neu geschrieben");
  assert.equal(fehlerausgabe.mock.calls.length, 0);
  assert.equal((await zeile(tenant)).owner_name, "Ada Lovelace");
});

test("Kriterium 2: das Löschen der Mandantendaten entfernt die eigene Nummer auch aus der Zeile", async () => {
  const { a, tenant } = await zweiInstanzen();
  await a.setPrivateNumber(tenant, EIGENE_NUMMER);
  await a.drainFlushes();

  const entfernt = await a.eraseTenantData(tenant);
  await a.drainFlushes();

  assert.equal(entfernt.privateNumber, 1);
  assert.equal((await zeile(tenant)).private_number, null);
});

test("Kriterium 2: ein Patch mit nur der Zeitzone lässt das Land stehen, das eine andere Instanz gesetzt hat", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await b.setTenantGeo(tenant, { country: "AT" });
  await b.drainFlushes();

  await a.setTenantGeo(tenant, { timezone: "Europe/Vienna" });
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();

  const stand = await zeile(tenant);
  assert.equal(stand.country, "AT");
  assert.equal(stand.timezone, "Europe/Vienna");
});

test("Kriterium 2: das Löschen von Mandantendaten auf einer Instanz ohne die Nummer entfernt die Nummer einer anderen Instanz und zählt sie", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await b.setPrivateNumber(tenant, EIGENE_NUMMER);
  await b.drainFlushes();

  const entfernt = await a.eraseTenantData(tenant);
  await a.drainFlushes();

  assert.equal(entfernt.privateNumber, 1);
  assert.equal((await zeile(tenant)).private_number, null);
});

test("Kriterium 2: das Löschen von Mandantendaten mit nur einem Anruf speichert den Zustand", async () => {
  const abfragen = [];
  const { b: a, tenant } = await zweiInstanzen((text) => abfragen.push(text));
  a.createCall({ direction: "outbound", to: "+4915100000001", goal: "Test", tenantId: tenant });
  await a.drainFlushes();
  abfragen.length = 0;

  const entfernt = await a.eraseTenantData(tenant);
  await a.drainFlushes();

  assert.equal(entfernt.calls, 1);
  assert.equal(entfernt.actionItems, 0);
  assert.ok(speicherTransaktionen(abfragen) > 0, "der Zustand wird nach der Löschung in einer eigenen Transaktion gespeichert");
});

test("Kriterium 2: das Löschen von Mandantendaten ohne etwas zu entfernen speichert nichts", async () => {
  const abfragen = [];
  const { b: a, tenant } = await zweiInstanzen((text) => abfragen.push(text));
  await a.drainFlushes();
  abfragen.length = 0;

  const entfernt = await a.eraseTenantData(tenant);
  await a.drainFlushes();

  assert.equal(entfernt.calls, 0);
  assert.equal(entfernt.actionItems, 0);
  assert.equal(entfernt.privateNumber, 0);
  assert.equal(speicherTransaktionen(abfragen), 0, "ohne etwas zu entfernen läuft außer der Löschung keine Transaktion");
  assert.ok(!abfragen.some((text) => /^\s*(UPDATE|INSERT)[^;]*\btenants?\b/i.test(text) && !/private_number/i.test(text)));
});
