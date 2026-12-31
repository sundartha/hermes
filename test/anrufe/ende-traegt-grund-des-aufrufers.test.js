import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, starteHermesAufTestdatenbank, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_ende_grund_kunde";
const ABSENDER = "+491700006759";
const ZIEL = "+491711236759";
const ZEITGRENZE_MS = 120_000;

const nurGrundAendern = (callId) => ({
  tabelle: "call",
  bei: "UPDATE",
  wenn: `NEW.id = '${callId}' AND NEW.failure_reason IS DISTINCT FROM OLD.failure_reason AND NEW.status = OLD.status`,
});

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function zweiInstanzenMitAnruf() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const b = await neueInstanz(db);
  const { id } = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(id);
  return { db, a, b, id };
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
  return rows[0];
}

test("Ende-Grund: hat eine Instanz den Grund gespeichert, behaelt ihn der Anruf, wenn eine andere ihn ohne Grund beendet", async () => {
  const { db, a, b, id } = await zweiInstanzenMitAnruf();
  await a.recordFailureReason(id, "busy");
  await b.endCallRecord(id, "failed");
  assert.deepEqual(await zeileVon(db, id), { status: "failed", failure_reason: "busy" });
});

test("Ende-Grund: lehnt die Datenbank das Speichern des Grunds allein ab, steht er trotzdem am Anruf, wenn ihn das Ende mitbringt", async (t) => {
  const { db, a, b, id } = await zweiInstanzenMitAnruf();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), nurGrundAendern(id));
  await assert.rejects(async () => a.recordFailureReason(id, "no-answer"), { message: stoerung.meldung });
  await b.endCallRecord(id, "failed", { grund: "no-answer" });
  await stoerung.beheben();
  assert.deepEqual(await zeileVon(db, id), { status: "failed", failure_reason: "no-answer" });
});

const GEKAPPTER_ANRUF = "call_ende_grund_kappung";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, $1, 'outbound', 'active', $3, $4, 'Test', $5, $5, 2, 'telnyx')`;

test("Ende-Grund: laeuft ein Anruf ueber seine Hoechstdauer und lehnt die Datenbank den Grund allein ab, endet er zur Hoechstdauer mit dem Grund max-duration-cap", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { FRISTEN_TAKT_MS: "40" } });
  t.after(() => srv.stop());
  const stoerung = await stoereDatenbank(t, srv.sql, nurGrundAendern(GEKAPPTER_ANRUF));
  await srv.sql(ANRUF_SQL, [GEKAPPTER_ANRUF, BOOTSTRAP_TENANT_ID, ABSENDER, ZIEL, "2026-01-01T00:00:00.000Z"]);
  await setzeFrist(srv.sql, { callId: GEKAPPTER_ANRUF, art: "hoechstdauer", inZeit: "0 seconds" });
  const zeile = await srv.warteBis(t, async () => {
    const { rows } = await srv.sql("SELECT status, failure_reason, ended_at FROM call WHERE id = $1", [GEKAPPTER_ANRUF]);
    return rows[0].status !== "active" && rows[0];
  });
  await stoerung.beheben();
  assert.equal(new Date(zeile.ended_at).toISOString(), "2026-01-01T00:00:02.000Z");
  assert.equal(zeile.failure_reason, "max-duration-cap");
});
