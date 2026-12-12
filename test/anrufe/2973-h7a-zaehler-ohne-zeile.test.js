import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_h7a_ohne_zeile";

async function zeilenDesAnrufs(db, callId) {
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM call WHERE id = $1", [callId]);
  return rows[0].anzahl;
}

async function instanzMitAnruf() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [MANDANT]);
  const call = store.createCall({
    direction: "outbound",
    from: "+4930555000388",
    to: "+4915112349988",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  await store.persistCall(call.id);
  await db.query("DELETE FROM call WHERE id = $1", [call.id]);
  return { store, call, db };
}

test("H7a-13: fehlt die Zeile in der Datenbank, zaehlt der Stille-Zaehler nichts, wirft nicht und legt keine Zeile an", async () => {
  const { store, call, db } = await instanzMitAnruf();
  assert.equal(await store.countNoSpeechTurn(call.id), 0, "ohne Zeile zaehlt der Stille-Zaehler nichts");
  assert.equal(await store.countNoSpeechTurn(call.id), 0, "auch ein zweiter Aufruf zaehlt ohne Zeile nichts");
  assert.equal(await zeilenDesAnrufs(db, call.id), 0, "der Zaehler legt keine Anrufzeile an");
});

test("H7a-14: fehlt die Zeile in der Datenbank, zaehlt der Recherche-Zaehler nichts, wirft nicht und legt keine Zeile an", async () => {
  const { store, call, db } = await instanzMitAnruf();
  assert.equal(await store.countCallLookup(call.id), 0, "ohne Zeile zaehlt der Recherche-Zaehler nichts");
  assert.equal(await zeilenDesAnrufs(db, call.id), 0, "der Zaehler legt keine Anrufzeile an");
});
