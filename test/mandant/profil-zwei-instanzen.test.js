import { test } from "node:test";
import assert from "node:assert/strict";

import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const ZEILE_SQL = `SELECT data FROM profile WHERE tenant_id = $1`;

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
  const tenant = `profil-mandant-${laufendeNummer}`;
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQuery));
  return { a, b, tenant };
}

const gespeichert = async (tenantId) => {
  await gemeinsam.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  const { rows } = await gemeinsam.query(ZEILE_SQL, [tenantId]);
  return rows[0]?.data ?? null;
};

test("Kriterium 1: ein Profil von A steht in der Datenbank", async () => {
  const { a, tenant } = await zweiInstanzen();

  await a.setProfile(tenant, { allowConsult: true });

  assert.deepEqual(await gespeichert(tenant), { allowConsult: true });
});

test("Kriterium 2: getrennt gesetzte Felder von A und B stehen beide in data", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setProfile(tenant, { allowConsult: true });
  await b.setProfile(tenant, { allowCalendar: true });

  assert.deepEqual(await gespeichert(tenant), { allowConsult: true, allowCalendar: true });
});

test("Kriterium 3: ein von A gelöschtes Profil ist in der Datenbank weg", async () => {
  const { a, tenant } = await zweiInstanzen();

  await a.setProfile(tenant, { allowConsult: true });
  assert.equal(await a.deleteProfile(tenant), true);

  assert.equal(await gespeichert(tenant), null);
});

test("Kriterium 4: scheitert das Schreiben, bekommt der Aufrufer den Fehler und die Datenbank bleibt ohne Profil", async () => {
  const zustand = { kaputt: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (zustand.kaputt && /INSERT INTO profile/.test(text)) throw new Error("Datenbank weg");
  });

  zustand.kaputt = true;
  await assert.rejects(b.setProfile(tenant, { allowConsult: true }), /Datenbank weg/);
  zustand.kaputt = false;

  assert.equal(await gespeichert(tenant), null);
});

test("Kriterium 4: scheitert das Löschen, bekommt der Aufrufer den Fehler und das Profil bleibt", async () => {
  const zustand = { kaputt: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (zustand.kaputt && /DELETE FROM profile/.test(text)) throw new Error("Datenbank weg");
  });
  await b.setProfile(tenant, { allowConsult: true });

  zustand.kaputt = true;
  await assert.rejects(b.deleteProfile(tenant), /Datenbank weg/);
  zustand.kaputt = false;

  assert.deepEqual(await gespeichert(tenant), { allowConsult: true });
});

test("Kriterium 5: das Löschen eines unbekannten Profils meldet false und lässt andere Profile stehen", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  const anderer = `${tenant}-anderer`;
  await a.setProfile(anderer, { allowConsult: true });

  const ok = await b.deleteProfile(tenant);

  assert.equal(ok, false);
  assert.equal(await gespeichert(tenant), null);
  assert.deepEqual(await gespeichert(anderer), { allowConsult: true });
});

test("Kriterium 5: ein Patch ohne erlaubte Schlüssel legt wie bisher ein leeres Profil an", async () => {
  const { b, tenant } = await zweiInstanzen();

  const ergebnis = await b.setProfile(tenant, { unbekannt: 1 });

  assert.deepEqual(ergebnis.changed, []);
  assert.deepEqual(await gespeichert(tenant), {});
});

test("Startet Hermes neu, gelten die gesetzten Rechte eines Kunden weiter, und ein anderer Kunde bekommt sie nicht", async () => {
  const { a, tenant } = await zweiInstanzen();
  const anderer = `${tenant}-anderer`;
  await a.setProfile(tenant, { maxCallsPerHour: 7 });
  await a.setProfile(anderer, { maxCallsPerHour: 3 });

  const nachNeustart = await instanz(runnerFuer(gemeinsam));

  const stundenlimits = [(await nachNeustart.resolveProfile(tenant)).maxCallsPerHour, (await nachNeustart.resolveProfile(anderer)).maxCallsPerHour];
  assert.deepEqual(stundenlimits, [7, 3]);
});
