import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { legeNummernAn } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

let makePgStore, BOOTSTRAP;

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-absender-wahrheit-pg-"));
  process.env.DATA_DIR = dataDir;
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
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
