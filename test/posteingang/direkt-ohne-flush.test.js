import assert from "node:assert/strict";
import { test } from "node:test";

import { flushAnfang } from "../../src/utils/pg-pool.ts";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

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
  const { item } = await a.addActionItem(call.id, "Rueckruf bei Meier");
  await a.save();
  assert.deepEqual(await punkte(db), [{ id: item.id, text: "Rueckruf bei Meier", done: false }]);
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
  const { item } = await a.addActionItem(call.id, "Rueckruf bei Meier");
  await a.save();
  assert.deepEqual((await b.callActionItems(call.id)).map((punkt) => punkt.text), ["Rueckruf bei Meier"]);
  await db.query(`UPDATE action_item SET done = true`);
  await b.save();
  assert.deepEqual(await punkte(db), [{ id: item.id, text: "Rueckruf bei Meier", done: true }]);
});

test("Posteingang direkt: ein Aktionspunkt nur in der Kopie und eine Benachrichtigung zu einem Anruf, den das gescheiterte Speichern nicht geschrieben hat, werden nicht nachgeschrieben", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let abgelehnt = true;
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => abgelehnt, abgelehnt: (text) => abgelehnt && text.includes("INSERT INTO call\n") }));
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  neuerPunkt(a, { callId: call.id, id: "ai_spaeter", text: "Rueckruf bei Meier" });
  neueMeldung(a, { callId: call.id, id: "n_spaeter", title: "Zusammenfassung" });
  await a.save();
  assert.deepEqual(await punkte(db), []);
  assert.deepEqual(await meldungen(db), []);
  abgelehnt = false;
  await a.save();
  assert.deepEqual(await punkte(db), []);
  assert.deepEqual(await meldungen(db), []);
});

test("Posteingang direkt: ein abgelehntes Schreiben meldet den Fehler und wird beim naechsten Speichern wiederholt", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  let ablehnen = true;
  const a = await instanz(runnerMit(runner, { abgelehnt: (text) => ablehnen && text.includes("INSERT INTO notification") }));
  neueMeldung(a, { id: "n_offen", title: "Hinweis" });
  a.save();
  await assert.rejects(() => a.drainFlushes(), /Posteingang abgelehnt/);
  assert.ok(log.mock.calls.some((aufruf) => String(aufruf.arguments[0]).startsWith("[pg] Posteingang speichern fehlgeschlagen:")));
  assert.deepEqual(await meldungen(db), []);
  ablehnen = false;
  await a.save();
  assert.deepEqual((await meldungen(db)).map((zeile) => zeile.id), ["n_offen"]);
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

test("Posteingang direkt: eine Meldung ohne Anruf wird nur beim Standard-Mandanten geschrieben, nie bei einem anderen", async (t) => {
  t.mock.method(console, "error", () => {});
  const { a, db } = await aufbauMitFremdemMandant({ flushAbgelehnt: () => true });
  const [ersterMandant] = a.load().tenants;
  assert.equal(ersterMandant.id, FREMDER_MANDANT);
  neueMeldung(a, { id: "n_ohne_anruf", title: "Hinweis ohne Anruf" });
  await a.save();
  const zeilen = (await db.query(`SELECT id, tenant_id FROM notification`)).rows;
  assert.deepEqual(zeilen, [{ id: "n_ohne_anruf", tenant_id: BOOTSTRAP_TENANT_ID }]);
});

test("Posteingang direkt: eine Meldung zu einem Anruf eines anderen Mandanten landet bei diesem Mandanten", async (t) => {
  t.mock.method(console, "error", () => {});
  const { a, db } = await aufbauMitFremdemMandant({ flushAbgelehnt: () => false });
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: FREMDER_MANDANT });
  await a.persistCall(call.id);
  await a.addNotification("Zusammenfassung", "x", call.id);
  const [fremde] = a.load().notifications;
  neueMeldung(a, { id: "n_standard", title: "Hinweis ohne Anruf" });
  await a.save();
  const zeilen = (await db.query(`SELECT id, tenant_id FROM notification ORDER BY id`)).rows;
  assert.deepEqual(zeilen, [
    { id: "n_standard", tenant_id: BOOTSTRAP_TENANT_ID },
    { id: fremde.id, tenant_id: FREMDER_MANDANT },
  ]);
});

test("Posteingang direkt: eine bereits geschriebene Meldung wird beim naechsten Speichern nicht erneut angefasst", async () => {
  const { runner } = await makePgTestStore();
  const mitschrift = [];
  const a = await instanz(runnerMit(runner, { mitschrift }));
  neueMeldung(a, { id: "n_einmal", title: "Einmal" });
  await a.save();
  assert.ok(mitschrift.some((text) => /INSERT INTO notification/.test(text)));
  mitschrift.length = 0;
  await a.save();
  assert.deepEqual(
    mitschrift.filter((text) => /notification|action_item/.test(text)),
    [],
  );
});

function logzeilenMitAnfang(fehlerausgabe, anfang) {
  const aufrufe = fehlerausgabe.mock.calls;
  return aufrufe.map((aufruf) => aufruf.arguments).filter((argumente) => argumente[0] === anfang);
}

test("Posteingang direkt: ein abgelehntes Schreiben steht mit der Fehlermeldung im Log und kommt als derselbe Fehler beim Speichern an", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { runner } = await makePgTestStore();
  const a = await instanz(runnerMit(runner, { abgelehnt: (text) => text.includes("INSERT INTO notification") }));
  neueMeldung(a, { id: "n_abgelehnt", title: "Hinweis" });
  a.save();
  const fehler = await a.drainFlushes().then(() => null, (grund) => grund);
  assert.ok(fehler instanceof Error, "der abgelehnte Posteingang kommt als Error beim Speichern an");
  assert.equal(fehler.message, "Posteingang abgelehnt");
  assert.deepEqual(
    logzeilenMitAnfang(log, "[pg] Posteingang speichern fehlgeschlagen:"),
    [["[pg] Posteingang speichern fehlgeschlagen:", "Posteingang abgelehnt"]],
  );
});
