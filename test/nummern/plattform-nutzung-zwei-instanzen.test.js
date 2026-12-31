import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const E164 = "+15005550006";
const ZWEITE = "+15005550007";
const ZWECK = "outbound_ani";
const ANDERER_ZWECK = "alert_sms_sender";
const ABFRAGE = "SELECT e164, purpose, released_at IS NULL AS offen FROM platform_number_use ORDER BY e164";
const SAEEN_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id, provider_number_id, bound_at)
  VALUES ($1, $2, $3, 'telnyx', $4, $5, $6)`;

const runnerFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

async function neueInstanz(db) {
  const store = makePgStoreMitSperre(runnerFuer(db));
  await store.init();
  return store;
}

const binden = (store, e164, { purpose = ZWECK } = {}) =>
  store.plattformBindungenAbgleichen([{ purpose, e164, provider: "telnyx", tenantId: null, note: null }]);

const loesen = (store, purpose = ZWECK) => store.plattformBindungenAbgleichen([{ purpose, e164: null, provider: "telnyx" }]);

test("Eine Instanz, die vorher nie gelesen hat, loescht beim Abgleich eines anderen Zwecks die Bindung der anderen nicht", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  await binden(a, E164);
  assert.deepEqual((await db.query(ABFRAGE)).rows, [{ e164: E164, purpose: ZWECK, offen: true }]);
  await binden(b, ZWEITE, { purpose: ANDERER_ZWECK });
  assert.deepEqual((await db.query(ABFRAGE)).rows, [
    { e164: E164, purpose: ZWECK, offen: true },
    { e164: ZWEITE, purpose: ANDERER_ZWECK, offen: true },
  ]);
});

test("Scheitert beim Wechsel der Plattform-Nummer das Anlegen der neuen Bindung, kommt der Fehler an und die alte Nummer bleibt gebunden", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = await neueInstanz(db);
  await binden(store, E164);
  await db.exec(`ALTER TABLE platform_number_use ADD CONSTRAINT neue_nummer_gesperrt CHECK (e164 <> '${ZWEITE}')`);
  await assert.rejects(binden(store, ZWEITE), /neue_nummer_gesperrt/);
  assert.deepEqual((await db.query(ABFRAGE)).rows, [{ e164: E164, purpose: ZWECK, offen: true }]);
});

test("Eine geschlossene Bindung derselben Nummer neben einer offenen bleibt mit Freigabezeit gespeichert", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  await binden(a, E164);
  await loesen(b);
  await binden(a, E164);
  const zeilen = (await db.query("SELECT released_at FROM platform_number_use WHERE e164 = $1 ORDER BY released_at NULLS LAST", [E164])).rows;
  assert.equal(zeilen.length, 2);
  assert.ok(zeilen[0].released_at, "die geschlossene hat eine Freigabezeit");
  assert.equal(zeilen[1].released_at, null);
});

test("Die Anbieter-Kennung einer Bindung steht in der Tabelle und kommt beim Lesen auf der anderen Instanz zurueck", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const b = await neueInstanz(db);
  await db.query(SAEEN_SQL, [`pnu_${E164}`, E164, ZWECK, "t_1", "pn_123", "2026-11-21T10:00:00.000Z"]);
  const [gelesen] = await b.plattformBindungenLesen();
  assert.equal(gelesen.providerNumberId, "pn_123");
  assert.equal(gelesen.tenantId, "t_1");
});
