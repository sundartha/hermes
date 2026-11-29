import assert from "node:assert/strict";
import { test } from "node:test";

import { flushAnfang } from "../../src/utils/pg-pool.ts";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const FLUSH_FRIST = flushAnfang()[1].text;
const MAX_MELDUNGEN = 50;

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

const neuerPunkt = (store, { callId, id, text }) =>
  store.load().actionItems.unshift({ id, callId, text, type: "todo", done: false, createdAt: "2026-01-01T00:00:00Z" });

const neueMeldung = (store, { callId = null, id, title }) =>
  store.load().notifications.unshift({ id, title, body: "x", callId, at: "2026-01-01T00:00:00Z" });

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
  neuerPunkt(a, { callId: call.id, id: "ai_offen", text: "Rueckruf bei Meier" });
  await a.save();
  assert.deepEqual(await punkte(db), [{ id: "ai_offen", text: "Rueckruf bei Meier", done: false }]);
});

test("Posteingang direkt: eine Benachrichtigung ohne Anruf steht in der Datenbank, auch wenn das Speichern des Bestands scheitert", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => true }));
  await a.addNotification("Hinweis", "ohne Anruf");
  await a.save();
  assert.deepEqual(
    (await meldungen(db)).map((zeile) => [zeile.title, zeile.call_id]),
    [["Hinweis", null]],
  );
});

test("Posteingang direkt: Instanz B liest den Aktionspunkt von Instanz A ohne Neustart und setzt ihn beim Speichern nicht zurueck", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let abgelehnt = false;
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => abgelehnt }));
  const call = await erfassterAnruf(a);
  const b = await instanz(runner);
  abgelehnt = true;
  neuerPunkt(a, { callId: call.id, id: "ai_von_a", text: "Rueckruf bei Meier" });
  await a.save();
  assert.deepEqual((await b.callActionItems(call.id)).map((punkt) => punkt.text), ["Rueckruf bei Meier"]);
  await db.query(`UPDATE action_item SET done = true`);
  await b.save();
  assert.deepEqual(await punkte(db), [{ id: "ai_von_a", text: "Rueckruf bei Meier", done: true }]);
});

test("Posteingang direkt: ein Eintrag zu einem Anruf, den das gescheiterte Speichern nicht geschrieben hat, geht nicht verloren", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let abgelehnt = true;
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => abgelehnt }));
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  neuerPunkt(a, { callId: call.id, id: "ai_spaeter", text: "Rueckruf bei Meier" });
  neueMeldung(a, { callId: call.id, id: "n_spaeter", title: "Zusammenfassung" });
  await a.save();
  assert.deepEqual(await punkte(db), []);
  assert.deepEqual(await meldungen(db), []);
  abgelehnt = false;
  await a.save();
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.id), ["ai_spaeter"]);
  assert.deepEqual((await meldungen(db)).map((zeile) => zeile.id), ["n_spaeter"]);
});

test("Posteingang direkt: ein abgelehntes Schreiben meldet den Fehler und wird beim naechsten Speichern wiederholt", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let ablehnen = true;
  const a = await instanz(runnerMit(runner, { abgelehnt: (text) => ablehnen && text.includes("INSERT INTO action_item") }));
  const call = await erfassterAnruf(a);
  neuerPunkt(a, { callId: call.id, id: "ai_offen", text: "Rueckruf bei Meier" });
  a.save();
  await assert.rejects(() => a.drainFlushes(), /Posteingang abgelehnt/);
  assert.ok(log.mock.calls.some((aufruf) => String(aufruf.arguments[0]).startsWith("[pg] Posteingang speichern fehlgeschlagen:")));
  assert.deepEqual(await punkte(db), []);
  ablehnen = false;
  await a.save();
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.id), ["ai_offen"]);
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

test("Posteingang direkt: offene Meldungen werden geschrieben und auf das Maximum gekuerzt", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => true }));
  for (let nr = 0; nr < MAX_MELDUNGEN + 3; nr += 1) neueMeldung(a, { id: `n_${nr}`, title: `Meldung ${nr}` });
  await a.save();
  const stehen = await meldungen(db);
  assert.equal(stehen.length, MAX_MELDUNGEN);
  assert.equal(stehen[0].title, "Meldung 3");
});
