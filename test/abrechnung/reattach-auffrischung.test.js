import { after, test } from "node:test";
import assert from "node:assert/strict";

import { BASE_ENV, OWNER_TEST_NUMBER } from "../helpers.js";
import { neuePglite } from "../pglite-helfer.js";
import { pgliteAenderungen } from "../gemeinsam/pglite-instanz.js";
import { poolAufPglite, serverImportieren } from "./server-mit-testdatenbank.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const KURZE_HOECHSTDAUER_S = 8;
const KUNDE = "t_reattach_minuten";
const KONTINGENT_STARTER = 30;
const PERIODENBEGINN_2026_01_01_SEKUNDEN = Date.UTC(2026, 0, 1) / 1000;
const GEBUCHT_AM_2026_06_01 = "2026-06-01T00:00:00.000Z";
const ENDGRUND_MINUTEN_ERSCHOEPFT = "budget-exhausted";
const NUTZUNGSEREIGNIS_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, NULL, 'voice_minute', $3, 0, $4, false)`;

Object.assign(process.env, BASE_ENV, {
  ...pgSpeicherUmgebung("postgres://reattach-auffrischung.invalid/hermes"),
  SESSION_SECRET: "x",
  MINUTEN_STARTER: String(KONTINGENT_STARTER),
});

const pglite = await neuePglite();
const db = { query: (text, params) => pglite.query(text, params), exec: (sql) => pglite.exec(sql) };
poolAufPglite(db);
const { BOOTSTRAP_TENANT_ID, legeMandantAn, legeNummernAn, makePgStore, warteBis } = await import("../pg-helpers.js");
const store = await import("../../src/store/eingang.js");
await store.oeffneSpeicher();
await legeMandantAn(db, KUNDE, {
  kycLevel: "card",
  ownerName: "Kunde Wiederanbindung",
  stripePlanSlug: "starter",
  stripeCurrentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN,
});
await db.query("SELECT set_config('app.current_tenant', '', false)");
await legeNummernAn(db, { numbers: [{ id: "num_reattach", ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active", providerNumberId: null }] });

const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});
const basis = `http://127.0.0.1:${server.address().port}`;

const andereInstanz = makePgStore({ withClient: (arbeit) => arbeit(db) });
await andereInstanz.init();

async function aktiverAnrufDerAnderenInstanz(tenantId = BOOTSTRAP_TENANT_ID) {
  const anruf = andereInstanz.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId, maxDurationS: KURZE_HOECHSTDAUER_S });
  await andereInstanz.persistCall(anruf.id);
  await andereInstanz.markAnswered(anruf.id);
  return anruf.id;
}

test("Ein Anruf des Betreibers endet nach der Wiederanbindung ueber /voice/status nicht als Minuten erschoepft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await aktiverAnrufDerAnderenInstanz();
  const antwort = await abrufMitFrist(`${basis}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await store.leseCallUngebunden(callId))?.status === "completed");
  assert.notEqual((await store.leseCallUngebunden(callId)).failureReason, ENDGRUND_MINUTEN_ERSCHOEPFT);
});

test("Ein Anruf der anderen Instanz endet bei der Wiederanbindung mit dem Grund der Minuten-Wache, wenn die andere Instanz die Restminuten des Kunden gebucht hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  await pglite.query("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", [KUNDE]);
  const callId = await aktiverAnrufDerAnderenInstanz(KUNDE);
  await pglite.query(NUTZUNGSEREIGNIS_SQL, ["ue_reattach_minuten", KUNDE, KONTINGENT_STARTER, GEBUCHT_AM_2026_06_01]);
  const antwort = await abrufMitFrist(`${basis}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "in-progress" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await store.leseCallUngebunden(callId))?.status !== "active");
  assert.equal(
    (await store.leseCallUngebunden(callId)).failureReason,
    ENDGRUND_MINUTEN_ERSCHOEPFT,
    "die Restminuten des Kunden sind 0, die Wiederanbindung beendet den Anruf, statt ihn bis zur Hoechstdauer laufen zu lassen",
  );
});
