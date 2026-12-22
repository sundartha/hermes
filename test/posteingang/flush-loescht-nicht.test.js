import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { makePgStore, BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";

const FRIST_TAGE = 30;
const MS_JE_TAG = 86_400_000;

const runnerFuer = (db) => ({ withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }) });

async function zweiteInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function erfassterAnruf(store) {
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return call;
}

const punkte = async (db) => (await db.query(`SELECT id, text, done FROM action_item ORDER BY seq`)).rows;
const meldungen = async (db) => (await db.query(`SELECT title, call_id FROM notification ORDER BY seq`)).rows;

test("Das Speichern auf einer Instanz loescht keinen Aktionspunkt und keine Benachrichtigung, die eine andere Instanz geschrieben hat", async () => {
  const { store: a, db } = await makePgTestStore();
  const call = await erfassterAnruf(a);
  const b = await zweiteInstanz(db);
  await a.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  await a.addNotification("Zusammenfassung", "Meier ruft zurueck", call.id);
  await b.save();
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.text), ["Rueckruf bei Meier"]);
  assert.deepEqual((await meldungen(db)).map((zeile) => zeile.title), ["Zusammenfassung"]);
});

test("Ein von der Aufbewahrung geloeschter erledigter Aktionspunkt kommt beim Speichern einer Instanz, die ihn noch im Spiegel hat, nicht zurueck", async () => {
  const { store: a, db } = await makePgTestStore();
  const call = await erfassterAnruf(a);
  const alt = new Date(Date.now() - 2 * FRIST_TAGE * MS_JE_TAG).toISOString();
  await db.query(
    `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) VALUES ('ai_alt', $1, $2, 'Alt', 'todo', true, $3)`,
    [BOOTSTRAP_TENANT_ID, call.id, alt],
  );
  const b = await zweiteInstanz(db);
  await a.pruneOldData(FRIST_TAGE, FRIST_TAGE, FRIST_TAGE);
  assert.deepEqual(await punkte(db), []);
  await b.save();
  assert.deepEqual(await punkte(db), []);
});

test("Ein Aktionspunkt zu einem gespeicherten Anruf steht ohne weiteres Speichern in der Tabelle", async () => {
  const { store, db } = await makePgTestStore();
  const call = await erfassterAnruf(store);
  await store.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  assert.deepEqual((await punkte(db)).map((zeile) => [zeile.text, zeile.done]), [["Rueckruf bei Meier", false]]);
});

test("Ein geschriebener Aktionspunkt wird beim naechsten Speichern nicht noch einmal geschrieben", async () => {
  const { store, db } = await makePgTestStore();
  const call = await erfassterAnruf(store);
  await store.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  await store.save();
  assert.equal((await punkte(db)).length, 1);
  await db.query(`DELETE FROM action_item`);
  await store.save();
  assert.deepEqual(await punkte(db), []);
});

test("Eine Benachrichtigung zu einem gespeicherten Anruf steht ohne Speichern in der Tabelle und wird beim Speichern nicht erneut geschrieben", async () => {
  const { store, db } = await makePgTestStore();
  const call = await erfassterAnruf(store);
  await store.addNotification("Zusammenfassung", "Text", call.id);
  assert.deepEqual(await meldungen(db), [{ title: "Zusammenfassung", call_id: call.id }]);
  await db.query(`DELETE FROM notification`);
  await store.save();
  assert.deepEqual(await meldungen(db), []);
});

test("Ein Punkt eines Anrufs, dessen Mandant auf dieser Instanz geloescht wurde, wird beim Speichern nicht geschrieben", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  await store.addNotification("Zusammenfassung", "Text", call.id);
  await store.eraseTenantData(BOOTSTRAP_TENANT_ID);
  await store.save();
  assert.deepEqual(await punkte(db), []);
  assert.deepEqual(await meldungen(db), []);
});

test("Ein Umschalten des Aktionspunkts auf einer Instanz steht ohne Speichern in der Tabelle", async () => {
  const { store: a, db } = await makePgTestStore();
  const call = await erfassterAnruf(a);
  const { item } = await a.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  await a.toggleActionItem(BOOTSTRAP_TENANT_ID, item.id);
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.done), [true]);
  await a.toggleActionItem(BOOTSTRAP_TENANT_ID, item.id);
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.done), [false]);
});

test("Eine Instanz schreibt einen Aktionspunkt und eine Benachrichtigung, die schon in der Datenbank stehen und dort geloescht wurden, nicht noch einmal", async () => {
  const { store: a, db } = await makePgTestStore();
  const call = await erfassterAnruf(a);
  const b = await zweiteInstanz(db);
  await a.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  await b.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  await b.addActionItem(call.id, "Termin verschieben", "todo");
  await a.addNotification("Zusammenfassung", "Text", call.id);
  await db.query(`DELETE FROM action_item`);
  await db.query(`DELETE FROM notification`);
  await a.save();
  await b.save();
  assert.deepEqual(await punkte(db), []);
  assert.deepEqual(await meldungen(db), []);
});

test("Schlaegt das Umschalten eines Aktionspunkts in der Datenbank fehl, bekommt der Aufrufer den Fehler", async () => {
  const { store: a, db } = await makePgTestStore();
  const call = await erfassterAnruf(a);
  const { item } = await a.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  const b = makePgStore({
    withClient: (fn) =>
      fn({
        query: (text, params) => {
          if (/^\s*UPDATE\s+action_item/.test(text)) throw new Error("Umschalten kaputt");
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  });
  await b.init();
  await assert.rejects(b.toggleActionItem(BOOTSTRAP_TENANT_ID, item.id), /Umschalten kaputt/);
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.done), [false]);
});

test("Ein Aktionspunkt, dessen Anruf nur im Spiegel steht, loest kein Speichern aus und steht nicht in der Tabelle", async () => {
  const { db, runner } = await makePgTestStore();
  let abgelehnt = true;
  const store = makePgStore({
    withClient: (fn) =>
      fn({
        query: async (text, params) => {
          if (abgelehnt && text.includes("INSERT INTO call\n")) throw new Error("Anruf abgelehnt");
          return runner.withClient((echt) => echt.query(text, params));
        },
        exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
      }),
  });
  await store.init();
  const meldung = mock.method(console, "error", () => {});
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.drainFlushes().catch(() => {});
  meldung.mock.restore();
  assert.equal(await store.addActionItem(call.id, "Rueckruf bei Meier", "todo"), null);
  abgelehnt = false;
  await assert.rejects(() => store.persistCall(call.id), /Anruf abgelehnt/, "das abgelehnte Anlegen meldet persistCall");
  await store.drainFlushes();
  assert.deepEqual(await punkte(db), []);
});

test("Das Umschalten eines unbekannten Aktionspunkts liefert nichts, wirft nicht und stoesst kein Speichern an", async () => {
  const { store, db } = await makePgTestStore();
  const call = await erfassterAnruf(store);
  await store.addActionItem(call.id, "Rueckruf bei Meier", "todo");
  const meldung = mock.method(console, "error", () => {});
  const umgeschaltet = await store.toggleActionItem(BOOTSTRAP_TENANT_ID, "ai_gibt_es_nicht");
  await store.drainFlushes();
  meldung.mock.restore();
  assert.equal(umgeschaltet, null);
  assert.equal(meldung.mock.callCount(), 0);
  assert.deepEqual((await punkte(db)).map((zeile) => zeile.done), [false]);
});
