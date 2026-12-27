import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MENGE_VORHANDEN = 1200;
const MENGE_ZWEITER_VERSUCH = 3400;
const CENT = 7;

const STOERUNG_SQL = `CREATE TABLE ki_ausfall (an boolean);
  CREATE FUNCTION ki_pruefen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.kind = 'ai_token' AND EXISTS (SELECT 1 FROM ki_ausfall) THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER ki_pruefen BEFORE INSERT ON usage_event FOR EACH ROW EXECUTE FUNCTION ki_pruefen();`;
const AUSFALL_AN_SQL = "INSERT INTO ki_ausfall VALUES (true)";
const AUSFALL_AUS_SQL = "DELETE FROM ki_ausfall";
const ZEILEN_SQL = "SELECT tenant_id AS mandant, quantity::int AS menge FROM usage_event WHERE id = $1";

const { store, db } = await makePgTestStore();
await db.exec(STOERUNG_SQL);

async function aufbau(t, name) {
  const tenantId = `tenant_${name}`;
  const id = `ue_${name}`;
  await legeMandantAn(store, tenantId);
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  return {
    ereignis: (quantity) => ({ id, tenantId, kind: USAGE_EVENT_KIND.AI_TOKEN, quantity, costCents: CENT }),
    mengen: async () => {
      const { rows } = await db.query(ZEILEN_SQL, [id]);
      assert.ok(rows.every((zeile) => zeile.mandant === tenantId), "das Ereignis gehört dem Mandanten, der gebucht hat");
      return rows.map((zeile) => zeile.menge);
    },
    fehlermeldungen: () => fehlerausgabe.mock.calls.map((aufruf) => aufruf.arguments.map(String).join(" ")),
    stoeren: async () => {
      t.after(() => db.query(AUSFALL_AUS_SQL));
      await db.query(AUSFALL_AN_SQL);
    },
  };
}

test("Scheitert das Einmal-Schreiben mit der Id eines vorhandenen Ereignisses, lehnt der Speicher ab, und das vorhandene bleibt genau einmal mit seiner Menge in der Datenbank", async (t) => {
  const lauf = await aufbau(t, "gleiche_id_ausfall");
  await store.recordUsageEventBestaetigt(lauf.ereignis(MENGE_VORHANDEN));
  await lauf.stoeren();

  await assert.rejects(store.recordUsageEventOhneVormerkung(lauf.ereignis(MENGE_ZWEITER_VERSUCH)), /Datenbank weg/);

  assert.deepEqual(await lauf.mengen(), [MENGE_VORHANDEN]);
  assert.deepEqual(lauf.fehlermeldungen(), [], "den möglichen Verlust protokolliert der Auslöser, nicht der Speicher");
});

test("Scheitert das Einmal-Schreiben eines neuen Ereignisses, lehnt der Speicher ab, das Ereignis steht nicht in der Datenbank, und der Speicher selbst protokolliert nichts", async (t) => {
  const lauf = await aufbau(t, "neu_ausfall");
  await lauf.stoeren();

  await assert.rejects(store.recordUsageEventOhneVormerkung(lauf.ereignis(MENGE_ZWEITER_VERSUCH)), /Datenbank weg/);

  assert.deepEqual(await lauf.mengen(), []);
  assert.deepEqual(lauf.fehlermeldungen(), [], "den Verlust protokolliert der Auslöser, nicht der Speicher");
});

test("Gelingt das Einmal-Schreiben, steht das Ereignis genau einmal in der Datenbank", async (t) => {
  const lauf = await aufbau(t, "neu_gelingt");

  await store.recordUsageEventOhneVormerkung(lauf.ereignis(MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(await lauf.mengen(), [MENGE_ZWEITER_VERSUCH]);
  assert.deepEqual(lauf.fehlermeldungen(), []);
});

test("Gelingt das Einmal-Schreiben mit vorhandener Id, bleibt es bei dem einen vorhandenen Ereignis", async (t) => {
  const lauf = await aufbau(t, "gleiche_id_gelingt");
  await store.recordUsageEventBestaetigt(lauf.ereignis(MENGE_VORHANDEN));

  await store.recordUsageEventOhneVormerkung(lauf.ereignis(MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(await lauf.mengen(), [MENGE_VORHANDEN]);
  assert.deepEqual(lauf.fehlermeldungen(), []);
});

test("Zweimal dieselbe Id gebucht ergibt ein Ereignis in der Datenbank mit der ersten Menge", async (t) => {
  const lauf = await aufbau(t, "doppelt_gebucht");

  await store.recordUsageEventBestaetigt(lauf.ereignis(MENGE_VORHANDEN));
  await store.recordUsageEventBestaetigt(lauf.ereignis(MENGE_ZWEITER_VERSUCH));

  assert.deepEqual(await lauf.mengen(), [MENGE_VORHANDEN]);
});
