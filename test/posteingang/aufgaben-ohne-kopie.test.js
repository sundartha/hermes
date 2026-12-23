import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore, legeMandantAn, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const K = BOOTSTRAP_TENANT_ID;
const FREMDER_KUNDE = "t_fremd_aufgaben";
const FRIST_TAGE = 30;
const LANGE_ABGELAUFEN = "2020-01-01T00:00:00.000Z";
const NOCH_IN_DER_FRIST = "2100-01-01T00:00:00.000Z";
const KONTEXT_MIT_TRANSAKTION = /set_config\(\s*'app\.current_tenant'\s*,\s*\$\d+\s*,\s*true\s*\)/i;
const KONTEXT_FUER_DIE_SITZUNG = /set_config\(\s*'app\.current_tenant'[^)]*false\s*\)/i;
const BEGINN = /^\s*BEGIN\b/i;
const ENDE = /^\s*(COMMIT|ROLLBACK)\b/i;

function runnerFuer(db, protokoll = [], fehlerBei = null) {
  return {
    withClient: (fn) =>
      fn({
        query: (text, params) => {
          protokoll.push(text);
          if (fehlerBei && fehlerBei(text)) throw new Error("Schreibfehler");
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

async function zweiInstanzen({ protokoll = [], fehlerBei = null } = {}) {
  const { store: a, db } = await makePgTestStore();
  const call = a.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: K });
  await a.persistCall(call.id);
  const b = makePgStore(runnerFuer(db, protokoll, fehlerBei));
  await b.init();
  return { a, b, db, callId: call.id };
}

const zeile = async (db, id) => (await db.query(`SELECT tenant_id, done FROM action_item WHERE id = $1`, [id])).rows[0];

async function kontextZuruecksetzen(db) {
  await db.query(`SELECT set_config('app.current_tenant', '', false)`);
}

async function kontextDanach(db) {
  const { rows } = await db.query(`SELECT current_setting('app.current_tenant', true) AS wert`);
  return rows[0].wert;
}

function transaktionUm(protokoll, stelle) {
  let beginn = -1;
  for (let i = stelle; i >= 0; i -= 1) {
    if (ENDE.test(protokoll[i])) break;
    if (BEGINN.test(protokoll[i])) {
      beginn = i;
      break;
    }
  }
  const ende = protokoll.findIndex((text, i) => i > stelle && ENDE.test(text));
  return { beginn, ende, abschnitt: beginn >= 0 && ende > beginn ? protokoll.slice(beginn, ende + 1) : [] };
}

function kontextNurInDerTransaktion(protokoll, betrifft) {
  const stellen = protokoll.map((text, i) => (betrifft.test(text) ? i : -1)).filter((i) => i >= 0);
  assert.ok(stellen.length > 0, `keine Abfrage auf ${betrifft} im Protokoll:\n${protokoll.join("\n")}`);
  for (const stelle of stellen) {
    const { beginn, ende, abschnitt } = transaktionUm(protokoll, stelle);
    assert.ok(beginn >= 0 && ende > stelle, `die Abfrage laeuft nicht zwischen BEGIN und COMMIT:\n${protokoll[stelle]}`);
    assert.ok(abschnitt.some((text) => KONTEXT_MIT_TRANSAKTION.test(text)), `in der Transaktion fehlt set_config(…, true):\n${abschnitt.join("\n")}`);
    assert.ok(!abschnitt.some((text) => KONTEXT_FUER_DIE_SITZUNG.test(text)), `in der Transaktion steht set_config(…, false):\n${abschnitt.join("\n")}`);
  }
}

test("Hakt Instanz A eine Aufgabe ab, liefert Instanz B sie erledigt; hakt B sie wieder auf, sieht A sie offen", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  const { item } = await a.addActionItem(callId, "Rueckruf bei Meier", "todo");

  const abgehakt = await a.toggleActionItem(K, item.id);
  assert.equal(abgehakt?.id, item.id);
  assert.equal(abgehakt.done, true);
  assert.deepEqual((await b.callActionItems(callId)).map((punkt) => [punkt.id, punkt.done]), [[item.id, true]]);

  const wiederOffen = await b.toggleActionItem(K, item.id);
  assert.equal(wiederOffen?.id, item.id);
  assert.equal(wiederOffen.done, false);
  assert.deepEqual((await a.callActionItems(callId)).map((punkt) => [punkt.id, punkt.done]), [[item.id, false]]);
  assert.deepEqual(await zeile(db, item.id), { tenant_id: K, done: false });
});

test("Zweimal Abhaken auf verschiedenen Instanzen kippt den Stand der Datenbank, nicht den einer Kopie", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  const { item } = await a.addActionItem(callId, "Termin bestaetigen", "todo");
  await a.toggleActionItem(K, item.id);
  const vonB = await b.toggleActionItem(K, item.id);
  const vonA = await a.toggleActionItem(K, item.id);
  assert.equal(vonB.done, false);
  assert.equal(vonA.done, true);
  assert.deepEqual(await zeile(db, item.id), { tenant_id: K, done: true });
});

test("Abhaken mit fremder Kennung oder fuer einen fremden Kunden liefert null und aendert nichts", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  await legeMandantAn(a, FREMDER_KUNDE);
  const { item } = await a.addActionItem(callId, "Unterlagen schicken", "todo");

  assert.equal(await b.toggleActionItem(K, "ai_gibt_es_nicht"), null);
  assert.equal(await b.toggleActionItem(FREMDER_KUNDE, item.id), null);
  assert.equal(await a.toggleActionItem(FREMDER_KUNDE, item.id), null);

  assert.deepEqual(await zeile(db, item.id), { tenant_id: K, done: false });
  assert.deepEqual((await b.callActionItems(callId)).map((punkt) => punkt.done), [false]);
});

test("Scheitert das Schreiben beim Abhaken, bekommt der Aufrufer den Fehler und die Aufgabe bleibt offen", async () => {
  let kaputt = false;
  const { a, b, db, callId } = await zweiInstanzen({ fehlerBei: (text) => kaputt && /UPDATE\s+action_item/i.test(text) });
  const { item } = await a.addActionItem(callId, "Angebot nachreichen", "todo");
  kaputt = true;
  await assert.rejects(() => b.toggleActionItem(K, item.id), /Schreibfehler/);
  assert.deepEqual(await zeile(db, item.id), { tenant_id: K, done: false });
  assert.deepEqual((await a.callActionItems(callId)).map((punkt) => punkt.done), [false]);
});

test("Der Speicher fuehrt keine Kopie der Aufgaben: load() hat keinen Schluessel actionItems", async () => {
  const { a, b, callId } = await zweiInstanzen();
  const { item } = await a.addActionItem(callId, "Rueckruf am Freitag", "todo");
  await b.toggleActionItem(K, item.id);
  assert.equal(a.load().actionItems, undefined);
  assert.equal(b.load().actionItems, undefined);
});

test("Mandanten-Loeschung auf B zaehlt die Aufgaben, die A angelegt hat, aus der Datenbank", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  await a.addActionItem(callId, "Erste", "todo");
  await a.addActionItem(callId, "Zweite", "todo");
  const removed = await b.eraseTenantData(K);
  assert.equal(removed.actionItems, 2);
  assert.deepEqual((await db.query(`SELECT id FROM action_item`)).rows, []);
});

test("Anlegen einer Aufgabe laesst keinen Kundenkontext auf der Verbindung zurueck", async () => {
  const protokoll = [];
  const { b, db, callId } = await zweiInstanzen({ protokoll });
  await kontextZuruecksetzen(db);
  protokoll.length = 0;
  const ergebnis = await b.addActionItem(callId, "Kontext pruefen", "todo");
  assert.equal(ergebnis?.duplicate, false);
  assert.ok(!(await kontextDanach(db)), "app.current_tenant gilt nach dem Anlegen noch auf der Verbindung");
  kontextNurInDerTransaktion(protokoll, /action_item/);
});

test("Lesen der Aufgaben eines Anrufs laesst keinen Kundenkontext auf der Verbindung zurueck", async () => {
  const protokoll = [];
  const { a, b, db, callId } = await zweiInstanzen({ protokoll });
  await a.addActionItem(callId, "Lesen pruefen", "todo");
  await kontextZuruecksetzen(db);
  protokoll.length = 0;
  assert.deepEqual((await b.callActionItems(callId)).map((punkt) => punkt.text), ["Lesen pruefen"]);
  assert.ok(!(await kontextDanach(db)), "app.current_tenant gilt nach dem Lesen noch auf der Verbindung");
  kontextNurInDerTransaktion(protokoll, /action_item/);
});

test("Abhaken einer Aufgabe laesst keinen Kundenkontext auf der Verbindung zurueck", async () => {
  const protokoll = [];
  const { a, b, db, callId } = await zweiInstanzen({ protokoll });
  const { item } = await a.addActionItem(callId, "Abhaken pruefen", "todo");
  await kontextZuruecksetzen(db);
  protokoll.length = 0;
  assert.equal((await b.toggleActionItem(K, item.id))?.done, true);
  assert.ok(!(await kontextDanach(db)), "app.current_tenant gilt nach dem Abhaken noch auf der Verbindung");
  kontextNurInDerTransaktion(protokoll, /action_item/);
});

test("Lesen aller Aufgaben eines Kunden fuer den Posteingang setzt den Kundenkontext nur innerhalb der Transaktion", async () => {
  const protokoll = [];
  const { a, b, callId } = await zweiInstanzen({ protokoll });
  await a.addActionItem(callId, "Posteingang pruefen", "todo");
  protokoll.length = 0;
  await b.takeInboxEntries(K, { includeSeen: true });
  kontextNurInDerTransaktion(protokoll, /FROM\s+action_item/i);
});

test("Aufbewahrung auf A zaehlt die geloeschten Aufgaben aus der Datenbank, auch offene und solche, die keine Instanz angelegt hat", async () => {
  const { a, db, callId } = await zweiInstanzen();
  const einfuegen = (id, done, angelegt) =>
    db.query(
      `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at) VALUES ($1,$2,$3,$1,'todo',$4,$5)`,
      [id, K, callId, done, angelegt],
    );
  await einfuegen("ai_alt_erledigt", true, LANGE_ABGELAUFEN);
  await einfuegen("ai_alt_offen", false, LANGE_ABGELAUFEN);
  await einfuegen("ai_neu_offen", false, NOCH_IN_DER_FRIST);
  const removed = await a.pruneOldData(FRIST_TAGE, FRIST_TAGE, FRIST_TAGE);
  assert.equal(removed.actionItems, 2);
  assert.deepEqual((await db.query(`SELECT id FROM action_item`)).rows, [{ id: "ai_neu_offen" }]);
});
