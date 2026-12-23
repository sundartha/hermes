import { test } from "node:test";
import assert from "node:assert/strict";

import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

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

const gemeinsam = await pgliteAlsRolleOhneSuperuser();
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
  const { rows } = await gemeinsam.query(ZEILE_SQL, [tenantId]);
  return rows[0]?.data ?? null;
};

async function letzteFlushs(...instanzen) {
  for (const speicher of instanzen) {
    await speicher.drainFlushes();
    speicher.save();
    await speicher.drainFlushes();
  }
}

test("Kriterium 1: ein Profil von A bleibt nach den letzten Flushs beider Instanzen in der Datenbank", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setProfile(tenant, { allowConsult: true });
  await letzteFlushs(a, b);

  assert.deepEqual(await gespeichert(tenant), { allowConsult: true });
});

test("Kriterium 2: getrennt gesetzte Felder von A und B stehen beide in data", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();
  await b.setProfile(tenant, { allowCalendar: true });
  await letzteFlushs(a, b);

  assert.deepEqual(await gespeichert(tenant), { allowConsult: true, allowCalendar: true });
});

test("Kriterium 3: ein von A gelöschtes Profil bleibt nach dem letzten Flush von B weg", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setProfile(tenant, { allowConsult: true });
  await a.drainFlushes();
  assert.equal(await a.deleteProfile(tenant), true);
  await letzteFlushs(a, b);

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
  await b.drainFlushes();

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
  await letzteFlushs(b);

  assert.deepEqual(ergebnis.changed, []);
  assert.deepEqual(await gespeichert(tenant), {});
});
