import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6778_kunde";
const ABGELEHNT = /anlegen gesperrt/;
const SPERRE_SQL = `CREATE OR REPLACE FUNCTION anlegen_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'anlegen gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anlegen_gesperrt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anlegen_gesperrt()`;

const instanzAuf = async (db) => {
  const store = makePgStore({ withClient: (fn) => fn({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) });
  await store.init();
  return store;
};

async function storeMitKunde() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanzAuf(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return { db, store: await instanzAuf(db) };
}

const neuerAnruf = (store) =>
  store.createCall({ direction: "inbound", from: "+4915112346778", to: "+4930555006778", tenantId: KUNDE, provider: "telnyx" });

test("6778 K1/K2: nach abgelehntem Anlegen wirft das erste persistCall und das zweite derselben Kennung wartet auf nichts", async () => {
  const { db, store } = await storeMitKunde();
  await db.exec(SPERRE_SQL);
  const call = neuerAnruf(store);
  await assert.rejects(store.persistCall(call.id), ABGELEHNT);
  await assert.doesNotReject(store.persistCall(call.id));
});

test("6778 K3: gelingt das Anlegen, bestaetigt persistCall und die Zeile steht", async () => {
  const { db, store } = await storeMitKunde();
  const call = neuerAnruf(store);
  await store.persistCall(call.id);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  assert.deepEqual((await db.query("SELECT id FROM call WHERE id = $1", [call.id])).rows, [{ id: call.id }]);
});
