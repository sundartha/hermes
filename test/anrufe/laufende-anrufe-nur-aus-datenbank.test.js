import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_laufend_kunde";
const ABSENDER = "+4930555006763";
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

const anlegen = (store, goal) =>
  store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal, tenantId: KUNDE, provider: "telnyx" });

async function mitLaufendemAnruf() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await neueInstanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(runner);
  const geschrieben = anlegen(a, "geschrieben");
  await a.persistCall(geschrieben.id);
  return { a, db, geschrieben };
}

async function mitNieGeschriebenemAnruf(t) {
  t.mock.method(console, "error", () => {});
  const { a, db, geschrieben } = await mitLaufendemAnruf();
  await db.exec(SPERRE_SQL);
  anlegen(a, NIE_GESCHRIEBEN);
  await assert.rejects(a.schreibvorgaengeAbwarten(), /anruf gesperrt/);
  return { a, geschrieben };
}

const kennungen = (anrufe) => anrufe.map((call) => call.id);

test("6759 K3: ein nie geschriebener Anruf zaehlt nicht zu den laufenden Anrufen des Mandanten", async (t) => {
  const { a, geschrieben } = await mitNieGeschriebenemAnruf(t);
  assert.deepEqual(kennungen(await a.activeCallsForSql(KUNDE)), [geschrieben.id]);
});

test("Sind die laufenden Anrufe eines Kunden nicht lesbar, kommt der Fehler an und nie eine leere Liste, sonst fehlten sie bei Minutengrenze und Doppelanruf", async (t) => {
  t.mock.method(console, "error", () => {});
  const { a, db } = await mitLaufendemAnruf();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "call", bei: "lesen" });
  await assert.rejects(a.activeCallsForSql(KUNDE), { message: stoerung.meldung });
  await stoerung.beheben();
});
