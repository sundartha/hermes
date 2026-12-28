import assert from "node:assert/strict";
import { test } from "node:test";

import { macheRueckfrageSql } from "../../src/store/rueckfrage-sql.js";
import { alsKunde, datenbankMitKunde, gespeicherterAnruf, instanzAuf } from "../helpers/anruf-lesen-speicher.js";

const KUNDE = "t_schreibfrist";
const ANDERER = "t_schreibfrist_anderer";
const FUENF_SEKUNDEN_ALS_KUNDE = [{ anweisung: "5s", sperre: "5s", kunde: KUNDE }];

const beobachtungSql = (ereignis) => `CREATE TABLE schreibprobe (anweisung text, sperre text, kunde text);
  CREATE FUNCTION schreiben_beobachten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO schreibprobe VALUES (current_setting('statement_timeout'), current_setting('lock_timeout'), current_setting('app.current_tenant'));
  RETURN NEW; END $$;
  CREATE TRIGGER schreiben_beobachten BEFORE ${ereignis} FOR EACH ROW EXECUTE FUNCTION schreiben_beobachten()`;

const beobachtet = async (db) => (await db.query("SELECT anweisung, sperre, kunde FROM schreibprobe")).rows;

test("eine Gebuehr wird unter dem Kunden gebucht, den sie betrifft, und das Buchen bricht nach 5 Sekunden ab, statt die Verbindung zu blockieren", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  await db.exec(beobachtungSql("INSERT ON usage"));
  await alsKunde(db, ANDERER);

  await store.addResearchFeeCostCents(KUNDE, 7);

  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});

test("die Zustellung einer Rueckfrage wird unter dem Kunden des Anrufs vermerkt, und das Vermerken bricht nach 5 Sekunden ab, statt die Verbindung zu blockieren", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await alsKunde(db, KUNDE);
  await db.query("UPDATE call SET consults = $2::jsonb WHERE id = $1", [callId, JSON.stringify([{ id: "c1", status: "open" }])]);
  await db.exec(beobachtungSql("UPDATE ON call"));
  await alsKunde(db, ANDERER);

  const rueckfragen = macheRueckfrageSql({ runner: { withClient: (arbeit) => arbeit(db) } });
  await rueckfragen.zustellungSetzen(callId, KUNDE, "c1");

  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});
