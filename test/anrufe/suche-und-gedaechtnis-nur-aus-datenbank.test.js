import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_6759_suche_kunde";
const VON_GESCHRIEBEN = "+4930555006773";
const VON_ABGELEHNT = "+4930555006774";
const NACH = "+4915112346773";
const ZIEL_ABGELEHNT = "nur im Arbeitsspeicher";
const VOR_ALLEN_ANRUFEN = "2000-01-01T00:00:00.000Z";
const ENDE_ABGELEHNT = "2026-12-01T09:00:00.000Z";
const RUNDEN_BIS_GELESEN = 40;
const GEDAECHTNIS_FEHLER = "[pg] gedaechtnis lesen fehlgeschlagen:";

const ABLEHNUNG_SQL = `CREATE OR REPLACE FUNCTION anruf_abgelehnt() RETURNS trigger AS $$ BEGIN
  IF NEW.goal = '${ZIEL_ABGELEHNT}' THEN RAISE EXCEPTION 'anruf abgelehnt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anruf_abgelehnt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anruf_abgelehnt()`;

function haltbarerRunner(db) {
  let halt = null;
  return {
    withClient: async (arbeit) => {
      const gehalten = halt;
      halt = null;
      if (gehalten) {
        gehalten.erreicht.resolve();
        await gehalten.offen.promise;
      }
      return arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) });
    },
    halteNaechsteVerbindung() {
      halt = { erreicht: Promise.withResolvers(), offen: Promise.withResolvers() };
      return { erreicht: halt.erreicht.promise, oeffnen: halt.offen.resolve };
    },
  };
}

async function gestarteteInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function instanzMitMandant(t) {
  const fehler = t.mock.method(console, "error", () => {});
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = haltbarerRunner(db);
  await gestarteteInstanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [MANDANT]);
  const store = await gestarteteInstanz(runner);
  await store.updateSettings(MANDANT, { allowCallMemory: true });
  const gemeldet = () => fehler.mock.calls.map((aufruf) => aufruf.arguments[0]);
  return { db, runner, store, gemeldet };
}

const ausgehend = (store, { goal, from }) =>
  store.createCall({ direction: "outbound", from, to: NACH, goal, tenantId: MANDANT, provider: "telnyx" });

async function anrufMitZeile(store) {
  const call = ausgehend(store, { goal: "geschrieben", from: VON_GESCHRIEBEN });
  await store.persistCall(call.id);
  return call;
}

async function mitAbgelehntemAnruf(t) {
  const welt = await instanzMitMandant(t);
  const geschrieben = await anrufMitZeile(welt.store);
  await welt.db.exec(ABLEHNUNG_SQL);
  const abgelehnt = ausgehend(welt.store, { goal: ZIEL_ABGELEHNT, from: VON_ABGELEHNT });
  await assert.rejects(welt.store.schreibvorgaengeAbwarten(), /anruf abgelehnt/);
  return { ...welt, geschrieben, abgelehnt };
}

test("6759 K3: die Anrufe des Mandanten enthalten keinen Anruf ohne Zeile, auch nicht mit Zeitgrenze", async (t) => {
  const { store, geschrieben, abgelehnt } = await mitAbgelehntemAnruf(t);
  abgelehnt.endedAt = ENDE_ABGELEHNT;
  assert.deepEqual((await store.anrufeDesMandanten(MANDANT)).map((call) => call.id), [geschrieben.id]);
  assert.deepEqual(await store.anrufeDesMandanten(MANDANT, VOR_ALLEN_ANRUFEN), []);
});

test("6759 K3: ein Gespraech eines Anrufs ohne Zeile gilt nicht als gebunden", async (t) => {
  const { store, abgelehnt } = await mitAbgelehntemAnruf(t);
  await store.recordElevenlabsConversationId(abgelehnt.id, "conv_ohne_zeile");
  assert.equal(await store.anderesAnrufMitKonversation("call_anderer", "conv_ohne_zeile"), false);
});

test("6759: die Pruefung auf ein gebundenes Gespraech wartet auf das noch offene Speichern der eigenen Instanz", async (t) => {
  const { db, runner, store } = await instanzMitMandant(t);
  const call = await anrufMitZeile(store);
  const halt = runner.halteNaechsteVerbindung();
  store.recordElevenlabsConversationId(call.id, "conv_offen");
  await halt.erreicht;
  const antwort = store.anderesAnrufMitKonversation("call_anderer", "conv_offen");
  for (let runde = 0; runde < RUNDEN_BIS_GELESEN; runde += 1) await db.query("SELECT 1");
  halt.oeffnen();
  assert.equal(await antwort, true);
});

test("6759 K3: das Gespraechsgedaechtnis kennt keinen Anruf ohne Zeile", async (t) => {
  const { store, abgelehnt } = await mitAbgelehntemAnruf(t);
  abgelehnt.result = { outcome: "Nur im Arbeitsspeicher", facts: [] };
  assert.deepEqual(await store.counterpartyMemoryGelesen(MANDANT, NACH), []);
});

test("6759 K3: scheitert das Lesen, bleibt das Gespraechsgedaechtnis leer", async (t) => {
  const { db, store, gemeldet } = await instanzMitMandant(t);
  const call = await anrufMitZeile(store);
  await store.zusammenfassungAbschliessen(call.id, { summary: "Termin am Montag", result: { outcome: "Termin am Montag", facts: [] }, actionItems: [] });
  assert.deepEqual(await store.counterpartyMemoryGelesen(MANDANT, NACH), [{ outcome: "Termin am Montag", facts: [] }]);
  await db.exec("ALTER TABLE call RENAME COLUMN result TO result_weg");
  assert.deepEqual(await store.counterpartyMemoryGelesen(MANDANT, NACH), []);
  assert.ok(gemeldet().includes(GEDAECHTNIS_FEHLER));
});
