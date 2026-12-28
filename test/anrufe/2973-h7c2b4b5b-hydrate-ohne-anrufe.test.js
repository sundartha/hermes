import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { mitInstanzHinterDatenbankRelais } from "./instanzen-auf-echtem-postgres.js";

const HTTP_NICHT_VERFUEGBAR = 503;
const FREMDER_ANRUF = "call_h7c2b5b_fremd";
const SIGNUP_TENANT_ID = "signup_h7c2b5b";
const SIGNUP_ANRUF = "call_h7c2b5b_signup";
const ANRUF_SQL = "SELECT id FROM call WHERE id = $1";

const neuerAnruf = () => ({ direction: "outbound", from: "+4930555000300", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });

test("H7c2b5b-1: nach init liest eine Instanz den Anruf einer anderen Instanz aus der Datenbank", async () => {
  const { store: a, runner } = await makePgTestStore();
  const fremd = a.createCall(neuerAnruf());
  await a.persistCall(fremd.id);
  const b = makePgStore(runner);
  await b.init();
  assert.equal((await b.leseCall(fremd.id)).id, fremd.id);
});

test("H7c2b5b-2: ensureTenant uebernimmt keinen laufenden Anruf des Kunden in die Bewachung und laesst die Zeile stehen", async () => {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id) VALUES ($1)`, [SIGNUP_TENANT_ID]);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ($1, $2, 'tok', 'inbound', 'active', now()::text)`,
    [SIGNUP_ANRUF, SIGNUP_TENANT_ID],
  );
  assert.equal(await store.ensureTenant(SIGNUP_TENANT_ID), true);
  assert.equal(store.anrufHierBewacht(SIGNUP_ANRUF), false);
  assert.equal((await db.query(ANRUF_SQL, [SIGNUP_ANRUF])).rows.length, 1);
});

test("H7c2b5b-3: hängt die Datenbank, antwortet GET /api/calls/:id für einen Anruf von Instanz A mit 503, nie mit 404 oder Anrufkörper", async (t) => {
  await mitInstanzHinterDatenbankRelais(t, { anrufe: [FREMDER_ANRUF] }, async ({ a: b, relais }) => {
    relais.anhalten();
    try {
      const antwort = await abrufMitFrist(`${b.localUrl}/api/calls/${FREMDER_ANRUF}`);
      assert.equal(antwort.status, HTTP_NICHT_VERFUEGBAR);
      const koerper = await antwort.json();
      assert.deepEqual(Object.keys(koerper), ["error"]);
      assert.match(koerper.error, /^[a-z_]+$/);
    } finally {
      relais.fortsetzen();
    }
  });
});
