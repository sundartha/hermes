import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_auftrag_instanz";
const NUMMER_ID = "num_auftrag_instanz";
const KENNUNG_A = "a-host:00000000-0000-4000-8000-0000000000a1";
const SCHLUESSEL = "schluessel-auftrag-instanz";

function einzelverbindung(db) {
  let kette = Promise.resolve();
  return {
    withClient(arbeit) {
      const lauf = kette.then(() => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }));
      kette = lauf.catch(() => {});
      return lauf;
    },
  };
}

async function besitzerDesAuftrags(db) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  const { rows } = await db.query("SELECT instanz FROM provisioning_job");
  return rows.map((zeile) => zeile.instanz);
}

async function aufbau(optionen = { kennung: KENNUNG_A }) {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = einzelverbindung(db);
  await makePgStoreMitSperre(runner).init();
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  await db.query("INSERT INTO tenant (id, status, idp_subject, country, kyc_level) VALUES ($1, 'active', $1, 'US', 'card')", [MANDANT]);
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [NUMMER_ID, MANDANT]);
  const store = makePgStoreMitSperre(runner, optionen);
  await store.init();
  return { db, store };
}

const ANLEGEN = { tenantId: MANDANT, numberId: NUMMER_ID, idempotencyKey: SCHLUESSEL, jetztIso: "2026-11-22T10:00:00.000Z" };

test("Nummernkauf: ein Speicher ohne eigene Kennung legt den Auftrag mit der Kennung dieses Prozesses an", async () => {
  const { db, store } = await aufbau({});
  await store.nummernSql().auftragAnlegen(ANLEGEN);
  const [besitzer] = await besitzerDesAuftrags(db);
  assert.match(besitzer, /^.+:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("Nummernkauf: ein neuer Auftrag traegt die Kennung der anlegenden Instanz, und ein Gesamt-Flush schreibt keine Spalte des Auftrags, auch wenn jemand ihn in den geladenen Zustand legt", async () => {
  const { db, store } = await aufbau();
  const auftrag = await store.nummernSql().auftragAnlegen(ANLEGEN);
  assert.deepEqual(await besitzerDesAuftrags(db), [KENNUNG_A]);

  await store.ensureTenant(MANDANT);
  store.load().provisioningJobs = [{ ...auftrag, instanz: "fremd-gesetzt", attempts: 3 }];
  store.save();
  await store.drainFlushes();
  const { rows } = await db.query("SELECT instanz, attempts FROM provisioning_job");
  assert.deepEqual(rows, [{ instanz: KENNUNG_A, attempts: 0 }]);
});
