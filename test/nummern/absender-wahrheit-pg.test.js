import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { neuePglite } from "../pglite-helfer.js";

let makePgStore, BOOTSTRAP, requestNumber, activateNumber, attachNumberRegistration, registerTenant, FROM_SOURCE;

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-absender-wahrheit-pg-"));
  process.env.DATA_DIR = dataDir;
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
  ({ requestNumber, activateNumber, attachNumberRegistration, registerTenant, FROM_SOURCE } =
    await import("../../src/store/state-ops.js"));
});

async function makePgTestStore() {
  const db = await neuePglite();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner };
}

async function reopen(runner) {
  const reopened = makePgStore(runner);
  await reopened.init();
  return reopened;
}

test("Call-Spalten (fromActualE164/fromSource) ueberleben einen echten Reopen", async () => {
  const { store, runner } = await makePgTestStore();
  const call = store.createCall({
    direction: "outbound",
    from: "+18643028341",
    to: "+4915005550002",
    tenantId: BOOTSTRAP,
  });
  await store.recordActualSender(call.id, { e164: "+18643028341", source: FROM_SOURCE.TENANT_DID });
  await store.save();

  const reopened = await reopen(runner);
  const gespeichert = await reopened.leseCall(call.id);
  assert.equal(gespeichert.fromActualE164, "+18643028341");
  assert.equal(gespeichert.fromSource, FROM_SOURCE.TENANT_DID);
  assert.equal(gespeichert.fromRegistrationSource, undefined);
});

test("number.providerAgentPhoneNumberId ueberlebt einen echten Reopen", async () => {
  const { store, runner } = await makePgTestStore();
  const state = store.load();
  registerTenant(state, "t_pg_test1");
  const { number } = requestNumber(state, {
    tenantId: "t_pg_test1",
    maxNumbers: 10,
    maxNumbersPerTenant: 5,
  }).wert;
  assert.equal(number.status, "provisioning", "Anfordern legt die Nummer gleich im Zustand provisioning an");
  activateNumber(state, number.id, { e164: "+18643028341", providerNumberId: "ext_1" });
  attachNumberRegistration(state, number.id, "phnum_pg_test1");
  await store.save();

  const reopened = await reopen(runner);
  const gespeicherteNummer = reopened.load().numbers.find((eintrag) => eintrag.id === number.id);
  assert.equal(gespeicherteNummer.providerAgentPhoneNumberId, "phnum_pg_test1");
});

test("Bestandszeile ohne gesetzte Werte hydriert als null (kein Backfill, kein undefined-Drift)", async () => {
  const { store, runner } = await makePgTestStore();
  const call = store.createCall({
    direction: "outbound",
    from: "+18643028341",
    to: "+4915005550002",
    tenantId: BOOTSTRAP,
  });
  const state = store.load();
  registerTenant(state, "t_pg_test2");
  const { number } = requestNumber(state, {
    tenantId: "t_pg_test2",
    maxNumbers: 10,
    maxNumbersPerTenant: 5,
  }).wert;
  assert.equal(number.status, "provisioning", "Anfordern legt die Nummer gleich im Zustand provisioning an");
  activateNumber(state, number.id, { e164: "+15005559999", providerNumberId: "ext_2" });
  await store.save();

  const reopened = await reopen(runner);
  const gespeicherterCall = await reopened.leseCall(call.id);
  assert.equal(gespeicherterCall.fromActualE164, null);
  assert.equal(gespeicherterCall.fromSource, null);
  assert.equal(gespeicherterCall.fromRegistrationSource, undefined);
  const gespeicherteNummer = reopened.load().numbers.find((eintrag) => eintrag.id === number.id);
  assert.equal(gespeicherteNummer.providerAgentPhoneNumberId, null, "NULL, kein undefined-Drift nach der Hydrierung");
});
