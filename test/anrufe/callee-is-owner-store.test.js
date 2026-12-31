import { test, before } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedState } from "../helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const TENANT = BOOTSTRAP_TENANT_ID;

let createCall, makePgStore;

before(async () => {
  await import("../../src/config.ts");
  ({ createCall } = await import("../../src/store/state-ops.js"));
  ({ makePgStore } = await import("../../src/store/pg.js"));
});

const newCallInput = (over = {}) => ({
  direction: "outbound",
  from: "+4930111222333",
  to: "+491713920012",
  tenantId: TENANT,
  ...over,
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, db, runner };
}

test("OC-P1-50: json createCall({calleeIsOwner:true}) -> call.calleeIsOwner === true", () => {
  const state = seedState({});
  const call = createCall(state, newCallInput({ calleeIsOwner: true }));
  assert.strictEqual(call.calleeIsOwner, true);
});

test("OC-P1-51: json createCall(...) OHNE den Parameter -> false, nie undefined/null", () => {
  const state = seedState({});
  const call = createCall(state, newCallInput());
  assert.strictEqual(call.calleeIsOwner, false);
  assert.equal(typeof call.calleeIsOwner, "boolean");
});

test('OC-P1-52: Rohwerte ("true", 1, {}) als Parameter -> false, nie der Rohwert', () => {
  const state = seedState({});
  assert.strictEqual(createCall(state, newCallInput({ calleeIsOwner: "true" })).calleeIsOwner, false);
  assert.strictEqual(createCall(state, newCallInput({ calleeIsOwner: 1 })).calleeIsOwner, false);
  assert.strictEqual(createCall(state, newCallInput({ calleeIsOwner: {} })).calleeIsOwner, false);
});

test("Ob der Angerufene oder der Anrufer der Auftraggeber selbst ist, steht nach einem Neustart unveraendert und je Seite getrennt am Anruf", async () => {
  const { store, runner } = await makePgTestStore();
  const anDenAuftraggeber = store.createCall(newCallInput({ calleeIsOwner: true, callerIsOwner: false }));
  const vomAuftraggeber = store.createCall(newInboundCallInput({ calleeIsOwner: false, callerIsOwner: true }));
  await store.persistCall(anDenAuftraggeber.id);
  await store.persistCall(vomAuftraggeber.id);

  const nachNeustart = makePgStore(runner);
  await nachNeustart.init();

  const markierungen = async ({ id }) => {
    const { calleeIsOwner, callerIsOwner } = await nachNeustart.leseCall(id);
    return { calleeIsOwner, callerIsOwner };
  };
  assert.deepEqual(await markierungen(anDenAuftraggeber), { calleeIsOwner: true, callerIsOwner: false });
  assert.deepEqual(await markierungen(vomAuftraggeber), { calleeIsOwner: false, callerIsOwner: true });
});

test("OC-P1-56: pg-Bestandszeile ohne Wert (Spalten-Default) -> Reopen -> false", async () => {
  const { store, runner, db } = await makePgTestStore();
  const created = store.createCall(newCallInput());
  await store.persistCall(created.id);
  await db.query("UPDATE call SET callee_is_owner = DEFAULT WHERE id = $1", [created.id]);
  const reopened = makePgStore(runner);
  await reopened.init();
  const call = await reopened.leseCall(created.id);
  assert.strictEqual(call.calleeIsOwner, false);
});

const newInboundCallInput = (over = {}) =>
  newCallInput({ direction: "inbound", from: "+491713920012", to: "+4930111222333", ...over });

test("IEP-P6-40: json createCall({callerIsOwner:true}) -> true; ohne Parameter false (Boolean, nie undefined)", () => {
  const state = seedState({});
  assert.strictEqual(createCall(state, newInboundCallInput({ callerIsOwner: true })).callerIsOwner, true);
  const ohne = createCall(state, newInboundCallInput());
  assert.strictEqual(ohne.callerIsOwner, false);
  assert.equal(typeof ohne.callerIsOwner, "boolean");
});

test('IEP-P6-41: Rohwerte ("true", 1, {}) -> false, nie der Rohwert', () => {
  const state = seedState({});
  assert.strictEqual(createCall(state, newInboundCallInput({ callerIsOwner: "true" })).callerIsOwner, false);
  assert.strictEqual(createCall(state, newInboundCallInput({ callerIsOwner: 1 })).callerIsOwner, false);
  assert.strictEqual(createCall(state, newInboundCallInput({ callerIsOwner: {} })).callerIsOwner, false);
});

test("IEP-P6-42: die zwei Owner-Felder sind unabhaengig - keines setzt das andere", () => {
  const state = seedState({});
  const eingehend = createCall(state, newInboundCallInput({ callerIsOwner: true }));
  assert.strictEqual(eingehend.callerIsOwner, true);
  assert.strictEqual(eingehend.calleeIsOwner, false, "Inbound-Owner-Ton setzt den OUTBOUND-Waechter nicht");

  const ausgehend = createCall(state, newCallInput({ calleeIsOwner: true }));
  assert.strictEqual(ausgehend.calleeIsOwner, true);
  assert.strictEqual(ausgehend.callerIsOwner, false);
});

test("IEP-P6-44: pg-Bestandszeile ohne Wert (Spalten-Default) -> Reopen -> false", async () => {
  const { store, runner, db } = await makePgTestStore();
  const created = store.createCall(newInboundCallInput());
  await store.persistCall(created.id);
  await db.query("UPDATE call SET caller_is_owner = DEFAULT WHERE id = $1", [created.id]);
  const reopened = makePgStore(runner);
  await reopened.init();
  const call = await reopened.leseCall(created.id);
  assert.strictEqual(call.callerIsOwner, false);
  assert.equal(typeof call.callerIsOwner, "boolean");
});
