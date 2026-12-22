import assert from "node:assert/strict";
import { test } from "node:test";

import { flushAnfang } from "../../src/utils/pg-pool.ts";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const FLUSH_FRIST = flushAnfang()[1].text;

function runnerMit(runner, { flushAbgelehnt = () => false, abgelehnt = () => false, mitschrift = [] } = {}) {
  const client = {
    query: async (text, params) => {
      mitschrift.push(text);
      if (text === FLUSH_FRIST && flushAbgelehnt()) throw new Error("Flush abgelehnt");
      if (abgelehnt(text, params)) throw new Error("Posteingang abgelehnt");
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function erfassterAnruf(store) {
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return call;
}

const punkte = async (db) => (await db.query(`SELECT id, text, done FROM action_item ORDER BY seq`)).rows;
const meldungen = async (db) => (await db.query(`SELECT id, title, call_id FROM notification ORDER BY seq`)).rows;

test("Posteingang direkt: ein noch nicht geschriebener Aktionspunkt steht in der Datenbank, auch wenn das Speichern des Bestands scheitert", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let abgelehnt = false;
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => abgelehnt }));
  const call = await erfassterAnruf(a);
  abgelehnt = true;
  const { item } = await a.addActionItem(call.id, "Rueckruf bei Meier");
  await a.save();
  assert.deepEqual(await punkte(db), [{ id: item.id, text: "Rueckruf bei Meier", done: false }]);
});

test("Posteingang direkt: Instanz B liest den Aktionspunkt von Instanz A ohne Neustart und setzt ihn beim Speichern nicht zurueck", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let abgelehnt = false;
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => abgelehnt }));
  const call = await erfassterAnruf(a);
  const b = await instanz(runner);
  abgelehnt = true;
  const { item } = await a.addActionItem(call.id, "Rueckruf bei Meier");
  await a.save();
  assert.deepEqual((await b.callActionItems(call.id)).map((punkt) => punkt.text), ["Rueckruf bei Meier"]);
  await db.query(`UPDATE action_item SET done = true`);
  await b.save();
  assert.deepEqual(await punkte(db), [{ id: item.id, text: "Rueckruf bei Meier", done: true }]);
});

test("Posteingang direkt: eine Benachrichtigung zu einem Anruf, den das gescheiterte Speichern nicht geschrieben hat, wird nicht nachgeschrieben", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let abgelehnt = true;
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => abgelehnt, abgelehnt: (text) => abgelehnt && text.includes("INSERT INTO call\n") }));
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.addNotification("Zusammenfassung", "x", call.id);
  await a.save();
  assert.deepEqual(await meldungen(db), []);
  abgelehnt = false;
  await a.save();
  assert.deepEqual(await meldungen(db), []);
});

test("Posteingang direkt: Speichern ohne offene Eintraege schreibt nichts in die Posteingangs-Tabellen", async () => {
  const { runner } = await makePgTestStore();
  const mitschrift = [];
  const a = await instanz(runnerMit(runner, { mitschrift }));
  await erfassterAnruf(a);
  mitschrift.length = 0;
  await a.save();
  assert.deepEqual(
    mitschrift.filter((text) => /notification|action_item/.test(text)),
    [],
  );
});

const FREMDER_MANDANT = "t_fremd_posteingang";

async function aufbauMitFremdemMandant({ flushAbgelehnt, mitschrift = [] }) {
  const { store: basis, db, runner } = await makePgTestStore();
  await legeMandantAn(basis, FREMDER_MANDANT);
  const a = await instanz(runnerMit(runner, { flushAbgelehnt, mitschrift }));
  const state = a.load();
  const fremd = state.tenants.find((tenant) => tenant.id === FREMDER_MANDANT);
  state.tenants = [fremd, ...state.tenants.filter((tenant) => tenant !== fremd)];
  return { a, db };
}

test("Posteingang direkt: eine Meldung zu einem Anruf eines anderen Mandanten landet bei diesem Mandanten", async (t) => {
  t.mock.method(console, "error", () => {});
  const { a, db } = await aufbauMitFremdemMandant({ flushAbgelehnt: () => false });
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: FREMDER_MANDANT });
  await a.persistCall(call.id);
  await a.addNotification("Zusammenfassung", "x", call.id);
  await a.save();
  const zeilen = (await db.query(`SELECT title, tenant_id FROM notification ORDER BY id`)).rows;
  assert.deepEqual(zeilen, [{ title: "Zusammenfassung", tenant_id: FREMDER_MANDANT }]);
});
