import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_laufend_kunde";
const ABSENDER = "+4930555006763";
const ABSENDER_NIE = "+4930555006764";
const ZIEL = "+4915112346763";
const NIE_GESCHRIEBEN = "nie geschrieben";

const SPERRE_SQL = `CREATE OR REPLACE FUNCTION anruf_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.goal = '${NIE_GESCHRIEBEN}' THEN RAISE EXCEPTION 'anruf gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anruf_gesperrt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anruf_gesperrt()`;

async function neueInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

const anlegen = (store, { goal, from }) =>
  store.createCall({ direction: "outbound", from, to: ZIEL, goal, tenantId: KUNDE, provider: "telnyx" });

async function mitNieGeschriebenemAnruf(t) {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await neueInstanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(runner);
  const geschrieben = anlegen(a, { goal: "geschrieben", from: ABSENDER });
  await a.persistCall(geschrieben.id);
  await db.exec(SPERRE_SQL);
  anlegen(a, { goal: NIE_GESCHRIEBEN, from: ABSENDER_NIE });
  await assert.rejects(a.schreibvorgaengeAbwarten(), /anruf gesperrt/);
  return { a, geschrieben };
}

const kennungen = (anrufe) => anrufe.map((call) => call.id);

test("6759 K3: ein nie geschriebener Anruf zaehlt nicht zu den laufenden Anrufen des Mandanten", async (t) => {
  const { a, geschrieben } = await mitNieGeschriebenemAnruf(t);
  assert.deepEqual(kennungen(await a.activeCallsForSql(KUNDE)), [geschrieben.id]);
});

test("6759 K3: ein nie geschriebener Anruf steht nicht in der Liste aller laufenden Anrufe", async (t) => {
  const { a, geschrieben } = await mitNieGeschriebenemAnruf(t);
  assert.deepEqual(kennungen(await a.aktiveAnrufeAlle()), [geschrieben.id]);
});

test("6759 K3: ein nie geschriebener Anruf belegt vor der Freigabe beim Anbieter keine Nummer", async (t) => {
  const { a } = await mitNieGeschriebenemAnruf(t);
  assert.equal(await a.numberHasActiveCall(ABSENDER), true);
  assert.equal(await a.numberHasActiveCall(ABSENDER_NIE), false);
});
