import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeReadRoutes } from "../../src/routes/api-read.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_ovs_kunde";
const ZIEL = "+4915112349966";
const ABSENDER = "+4930555000330";
const ENTFERNTE_SPALTEN = ["summary_sms_sent_at", "summary_mail_sent_at", "not_placed_mail_sent_at"];

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function datenbankOhneSpalten() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  for (const spalte of ENTFERNTE_SPALTEN) await db.exec(`ALTER TABLE call DROP COLUMN IF EXISTS ${spalte}`);
  return db;
}

async function leseAnruf(store, id) {
  const app = express();
  app.use(
    makeReadRoutes({
      store,
      config: {},
      audit: () => {},
      tenant: {
        requestTenant: () => KUNDE,
        requireTenant: () => KUNDE,
        tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId,
      },
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${id}`);
    return { status: antwort.status, koerper: await antwort.json() };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Anruf ohne Versandmarken-Spalten: ein neuer Anruf wird gespeichert und GET /api/calls/:id antwortet 200", async () => {
  const db = await datenbankOhneSpalten();
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.save();
  await a.drainFlushes();
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT id, to_e164 FROM call WHERE id = $1", [call.id]);
  assert.deepEqual(rows, [{ id: call.id, to_e164: ZIEL }]);
  const b = await neueInstanz(db);
  const antwort = await leseAnruf(b, call.id);
  assert.equal(antwort.status, 200);
  assert.equal(antwort.koerper.id, call.id);
});
