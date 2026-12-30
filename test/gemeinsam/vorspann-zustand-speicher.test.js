import assert from "node:assert/strict";
import test from "node:test";

import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();
const { vorspannZustand } = speicher;

const ANRUF = { tenantId: "t_eins", callId: "call_1" };
const ZWEITER = { tenantId: "t_zwei", callId: "call_zwei" };
const TTL_MS = 120_000;
const DIENST_ROLLE = "vorspann_dienst";

for (const mandant of [ANRUF.tenantId, ZWEITER.tenantId]) {
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [mandant]);
}
await db.exec(`CREATE ROLE ${DIENST_ROLLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
  GRANT USAGE ON SCHEMA public TO ${DIENST_ROLLE};
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${DIENST_ROLLE};
  SET ROLE ${DIENST_ROLLE};`);

test("Speicher-Zustand: angelegter Text ist je Mandant und Anruf lesbar, bis er geloescht wird", async () => {
  assert.equal(await vorspannZustand.leseText(ANRUF), undefined);
  await vorspannZustand.anlegen({ ...ANRUF, token: "tok", text: "Satz eins", ttlMs: TTL_MS });
  await vorspannZustand.anlegen({ ...ZWEITER, token: "tok2", text: "Satz zwei", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.leseText(ANRUF), "Satz eins");
  assert.equal(await vorspannZustand.leseText(ZWEITER), "Satz zwei");
  assert.equal(await vorspannZustand.leseText({ tenantId: ZWEITER.tenantId, callId: ANRUF.callId }), undefined);
  assert.equal(await vorspannZustand.leseText({ tenantId: "t_eins", callId: "call_2" }), undefined);
  await vorspannZustand.loesche(ANRUF);
  assert.equal(await vorspannZustand.leseText(ANRUF), undefined);
  assert.equal(await vorspannZustand.leseText(ZWEITER), "Satz zwei");
});
