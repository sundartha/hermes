import assert from "node:assert/strict";
import { test } from "node:test";

import { flushAnfang } from "../../src/utils/pg-pool.ts";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const FLUSH_FRIST = flushAnfang()[1].text;
const FREMDER_MANDANT = "t_fremd_anrufe";

function runnerMit(runner, { flushAbgelehnt = () => false, abgelehnt = () => false, mitschrift = [] } = {}) {
  const client = {
    query: async (text, params) => {
      mitschrift.push(text);
      if (text === FLUSH_FRIST && flushAbgelehnt()) throw new Error("Flush abgelehnt");
      if (abgelehnt(text, params)) throw new Error("Anruf abgelehnt");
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

async function neuerAnruf(store, tenantId = BOOTSTRAP_TENANT_ID) {
  const call = store.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId });
  await store.persistCall(call.id);
  return call;
}

const zeilen = async (db) => (await db.query(`SELECT id, tenant_id, status, failure_reason FROM call ORDER BY id`)).rows;

test("Anrufe direkt: eine Aenderung am Anruf steht in der Datenbank, auch wenn das Speichern des Bestands scheitert", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => true }));
  const call = await neuerAnruf(a);
  a.recordFailureReason(call.id, "sip-direkt");
  await a.save();
  assert.deepEqual((await zeilen(db)).map((zeile) => [zeile.id, zeile.failure_reason]), [[call.id, "sip-direkt"]]);
});

test("Anrufe direkt: Instanz A loescht beim Speichern keine Anrufzeile von Instanz B", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const b = await instanz(runner);
  const vonB = await neuerAnruf(b);
  const vonA = await neuerAnruf(a);
  await a.endCallRecord(vonA.id, "completed");
  await a.save();
  await b.save();
  await a.save();
  assert.deepEqual((await zeilen(db)).map((zeile) => zeile.id).sort(), [vonA.id, vonB.id].sort());
});

test("Anrufe direkt: Instanz B liest den beendeten Anruf von Instanz A ohne Neustart und ueberschreibt ihn beim Speichern nicht", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => true }));
  const b = await instanz(runner);
  const call = await neuerAnruf(a);
  await a.endCallRecord(call.id, "completed");
  a.recordFailureReason(call.id, "sip-a");
  await a.save();
  assert.equal((await b.leseCallAusDatenbank(call.id)).status, "completed");
  await db.query(`UPDATE call SET failure_reason = 'von-aussen'`);
  await b.save();
  assert.equal((await zeilen(db))[0].failure_reason, "von-aussen");
});

test("Anrufe direkt: ein abgelehntes Schreiben meldet den Fehler dem Aufrufer, haelt den anderen Mandanten nicht auf und wird vom Speichern nicht wiederholt", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { store: basis, db, runner } = await makePgTestStore();
  await legeMandantAn(basis, FREMDER_MANDANT);
  let ablehnen = false;
  const mitschrift = [];
  const grundAbgelehnt = (text, params) => text.includes("SET failure_reason") && params?.[0] === BOOTSTRAP_TENANT_ID;
  const a = await instanz(runnerMit(runner, { mitschrift, abgelehnt: (text, params) => ablehnen && (grundAbgelehnt(text, params) || (text.includes("INSERT INTO call") && params?.[1] === BOOTSTRAP_TENANT_ID)) }));
  const fremd = await neuerAnruf(a, FREMDER_MANDANT);
  const eigen = await neuerAnruf(a);
  ablehnen = true;
  await a.recordFailureReason(fremd.id, "sip-neu");
  await assert.rejects(() => a.recordFailureReason(eigen.id, "sip-neu"), /Anruf abgelehnt/);
  mitschrift.length = 0;
  a.save();
  const speicherFehler = await a.drainFlushes().then(() => null, (fehler) => fehler.message);
  assert.equal(speicherFehler, null, "das Speichern schreibt keinen Anruf und scheitert deshalb nicht am abgelehnten Anruf-Schreiben");
  assert.deepEqual(mitschrift.filter((text) => /INSERT INTO call\b/.test(text)), [], "das Speichern wiederholt das abgelehnte Anruf-Schreiben nicht");
  assert.equal(log.mock.calls.some((aufruf) => String(aufruf.arguments[0]).startsWith("[pg] Anrufe speichern fehlgeschlagen:")), false);
  const beiFehler = Object.fromEntries((await zeilen(db)).map((zeile) => [zeile.id, zeile.failure_reason === "sip-neu"]));
  assert.deepEqual(beiFehler, { [fremd.id]: true, [eigen.id]: false });
  ablehnen = false;
  await a.save();
  assert.deepEqual(Object.fromEntries((await zeilen(db)).map((zeile) => [zeile.id, zeile.failure_reason])), { [fremd.id]: "sip-neu", [eigen.id]: null });
});

test("Anrufe direkt: Speichern ohne Aenderung schreibt keine Anrufzeile erneut", async () => {
  const { runner } = await makePgTestStore();
  const mitschrift = [];
  const a = await instanz(runnerMit(runner, { mitschrift }));
  const call = await neuerAnruf(a);
  await a.endCallRecord(call.id, "completed");
  await a.save();
  mitschrift.length = 0;
  await a.save();
  assert.deepEqual(mitschrift.filter((text) => /INSERT INTO call\b/.test(text)), []);
});

test("Anrufe direkt: fuer einen Mandanten ohne offenen Anruf oeffnet das Speichern keine Transaktion", async (t) => {
  t.mock.method(console, "error", () => {});
  const { store: basis, runner } = await makePgTestStore();
  await legeMandantAn(basis, FREMDER_MANDANT);
  const transaktionen = [];
  const merkeMandant = (text, params) => {
    if (text.includes("app.current_tenant")) transaktionen.push(params[0]);
    return false;
  };
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => true, abgelehnt: merkeMandant }));
  await a.save();
  transaktionen.length = 0;
  await a.save();
  assert.equal(transaktionen.includes(FREMDER_MANDANT), false);
  await neuerAnruf(a, FREMDER_MANDANT);
  assert.equal(transaktionen.includes(FREMDER_MANDANT), true);
});

test("Anrufe direkt: eine beendete Anrufzeile, die in der Datenbank fehlt, wird nicht wieder angelegt", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  await a.endCallRecord(call.id, "completed");
  await a.save();
  await db.query(`DELETE FROM call WHERE id = $1`, [call.id]);
  await a.recordFailureReason(call.id, "sip-nach-loeschen");
  await a.save();
  assert.deepEqual(await zeilen(db), []);
  assert.equal(a.load().calls.includes(call), false);
});

test("Anrufe direkt: ein laufender Anruf, dessen Mandantendaten eine andere Instanz geloescht hat, wird nicht wieder angelegt", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const b = await instanz(runner);
  const call = await neuerAnruf(b);
  await b.save();
  assert.deepEqual((await a.eraseTenantData(BOOTSTRAP_TENANT_ID)).calls, 1);
  await b.recordFailureReason(call.id, "sip-nach-loeschen");
  await b.save();
  assert.deepEqual(await zeilen(db), []);
  assert.equal(b.load().calls.includes(call), false);
});

test("Anrufe direkt: ein laufender Anruf, der noch nie geschrieben wurde, wird angelegt", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = a.createCall({ direction: "inbound", from: "+4915112345678", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await a.save();
  assert.deepEqual((await zeilen(db)).map((zeile) => zeile.id), [call.id]);
});

test("Anrufe direkt: ein Anruf eines anderen Mandanten wird unter dessen Mandanten geschrieben", async (t) => {
  t.mock.method(console, "error", () => {});
  const { store: basis, db, runner } = await makePgTestStore();
  await legeMandantAn(basis, FREMDER_MANDANT);
  const a = await instanz(runnerMit(runner, { flushAbgelehnt: () => true }));
  const call = await neuerAnruf(a, FREMDER_MANDANT);
  a.recordFailureReason(call.id, "sip-fremd");
  await a.save();
  assert.deepEqual((await zeilen(db)).map((zeile) => [zeile.id, zeile.tenant_id]), [[call.id, FREMDER_MANDANT]]);
});
