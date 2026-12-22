import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const K = BOOTSTRAP_TENANT_ID;
const FRIST_TAGE = 30;
const LANGE_ABGELAUFEN = "2020-01-01T00:00:00.000Z";
const KONTEXT_MIT_TRANSAKTION = /set_config\(\s*'app\.current_tenant'\s*,\s*\$\d+\s*,\s*true\s*\)/i;
const KONTEXT_FUER_DIE_SITZUNG = /set_config\(\s*'app\.current_tenant'[^)]*false\s*\)/i;
const MELDUNGSTABELLE = /(INTO|FROM)\s+notification\b/i;
const BEGINN = /^\s*BEGIN\b/i;
const ENDE = /^\s*(COMMIT|ROLLBACK)\b/i;

function runnerFuer(db, protokoll = []) {
  return {
    withClient: (fn) =>
      fn({
        query: (text, params) => {
          protokoll.push(text);
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

async function zweiInstanzen({ protokoll = [] } = {}) {
  const { store: a, db } = await makePgTestStore();
  const call = a.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: K });
  await a.persistCall(call.id);
  const b = makePgStore(runnerFuer(db, protokoll));
  await b.init();
  return { a, b, db, callId: call.id };
}

const meldungszeilen = async (db) =>
  (await db.query(`SELECT tenant_id, title, body, call_id, reason FROM notification ORDER BY seq`)).rows;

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

test("Eine Meldung, die Instanz A zu einem Anruf anlegt, liefert Instanz B im Auszug des Kunden mit Titel, Text, Grund und Anruf", async () => {
  const { a, b, callId } = await zweiInstanzen();
  await a.addNotification("Anruf beendet", "Mailbox erreicht", { callId, reason: "mailbox" });
  const { notifications } = await b.exportTenantDataGelesen(K);
  assert.deepEqual(
    notifications.map(({ title, body, reason, callId: anruf }) => ({ title, body, reason, callId: anruf })),
    [{ title: "Anruf beendet", body: "Mailbox erreicht", reason: "mailbox", callId }],
  );
});

test("Eine Meldung ohne Anruf wird abgelehnt und landet nirgends in der Datenbank", async () => {
  const { a, b, db } = await zweiInstanzen();
  await assert.rejects(async () => a.addNotification("Ohne Anruf", "kein Bezug"));
  await assert.rejects(async () => a.addNotification("Ohne Anruf", "null als Bezug", null));
  await assert.rejects(async () => b.addNotification("Ohne Anruf", "nur ein Grund", { reason: "mailbox" }));
  await a.drainFlushes();
  await b.drainFlushes();
  await a.save();
  await a.drainFlushes();
  assert.deepEqual(await meldungszeilen(db), []);
});

test("Der Speicher fuehrt keine Kopie der Meldungen: load() hat keinen Schluessel notifications", async () => {
  const { a, b, callId } = await zweiInstanzen();
  await a.addNotification("Anruf beendet", "Text", { callId });
  assert.equal(a.load().notifications, undefined);
  assert.equal(b.load().notifications, undefined);
});

test("Anlegen einer Meldung laesst keinen Kundenkontext auf der Verbindung zurueck", async () => {
  const protokoll = [];
  const { b, db, callId } = await zweiInstanzen({ protokoll });
  await kontextZuruecksetzen(db);
  protokoll.length = 0;
  await b.addNotification("Kontext pruefen", "Text", { callId });
  assert.deepEqual((await meldungszeilen(db)).map((zeile) => zeile.title), ["Kontext pruefen"]);
  assert.ok(!(await kontextDanach(db)), "app.current_tenant gilt nach dem Anlegen der Meldung noch auf der Verbindung");
  kontextNurInDerTransaktion(protokoll, MELDUNGSTABELLE);
});

test("Mandanten-Loeschung auf B zaehlt die Meldungen, die A angelegt hat, aus der Datenbank", async () => {
  const { a, b, db, callId } = await zweiInstanzen();
  await a.addNotification("Erste", "x", { callId });
  await a.addNotification("Zweite", "y", { callId });
  const removed = await b.eraseTenantData(K);
  assert.equal(removed.notifications, 2);
  assert.deepEqual(await meldungszeilen(db), []);
});

test("Aufbewahrung zaehlt die geloeschten Meldungen aus der Datenbank, auch solche, die keine Instanz angelegt hat", async () => {
  const { a, db, callId } = await zweiInstanzen();
  const einfuegen = (id, at) =>
    db.query(`INSERT INTO notification (id, tenant_id, title, body, call_id, at) VALUES ($1, $2, $1, '', $3, $4)`, [id, K, callId, at]);
  await einfuegen("nt_alt", LANGE_ABGELAUFEN);
  await einfuegen("nt_neu", "2999-01-01T00:00:00.000Z");
  const removed = await a.pruneOldData(FRIST_TAGE, FRIST_TAGE, FRIST_TAGE);
  assert.equal(removed.notifications, 1);
  assert.deepEqual((await db.query(`SELECT id FROM notification`)).rows, [{ id: "nt_neu" }]);
});
