import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { legeNummernAn } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

let makePgStore, BOOTSTRAP, FROM_SOURCE;

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-absender-wahrheit-pg-"));
  process.env.DATA_DIR = dataDir;
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
  ({ FROM_SOURCE } = await import("../../src/store/state-ops.js"));
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner, db };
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
  await store.schreibvorgaengeAbwarten();

  const reopened = await reopen(runner);
  const gespeichert = await reopened.leseCall(call.id);
  assert.equal(gespeichert.fromActualE164, "+18643028341");
  assert.equal(gespeichert.fromSource, FROM_SOURCE.TENANT_DID);
  assert.equal(gespeichert.fromRegistrationSource, undefined);
});

test("number.providerAgentPhoneNumberId ueberlebt einen echten Reopen", async () => {
  const { runner, db } = await makePgTestStore();
  const number = { id: "num_pg_test1", tenantId: "t_pg_test1", status: "active", e164: "+18643028341", providerNumberId: "ext_1", providerAgentPhoneNumberId: "phnum_pg_test1" };
  await legeNummernAn(db, { numbers: [number] });

  const reopened = await reopen(runner);
  const gespeicherteNummer = (await reopened.nummernbildVon(number.tenantId)).numbers.find((eintrag) => eintrag.id === number.id);
  assert.equal(gespeicherteNummer.providerAgentPhoneNumberId, "phnum_pg_test1");
});

test("Bestandszeile ohne gesetzte Werte hydriert als null (kein Backfill, kein undefined-Drift)", async () => {
  const { store, runner, db } = await makePgTestStore();
  const call = store.createCall({
    direction: "outbound",
    from: "+18643028341",
    to: "+4915005550002",
    tenantId: BOOTSTRAP,
  });
  const number = { id: "num_pg_test2", tenantId: "t_pg_test2", status: "active", e164: "+15005559999", providerNumberId: "ext_2" };
  await legeNummernAn(db, { numbers: [number] });
  await store.schreibvorgaengeAbwarten();

  const reopened = await reopen(runner);
  const gespeicherterCall = await reopened.leseCall(call.id);
  assert.equal(gespeicherterCall.fromActualE164, null);
  assert.equal(gespeicherterCall.fromSource, null);
  assert.equal(gespeicherterCall.fromRegistrationSource, undefined);
  const gespeicherteNummer = (await reopened.nummernbildVon(number.tenantId)).numbers.find((eintrag) => eintrag.id === number.id);
  assert.equal(gespeicherteNummer.providerAgentPhoneNumberId, null, "NULL, kein undefined-Drift nach der Hydrierung");
});
