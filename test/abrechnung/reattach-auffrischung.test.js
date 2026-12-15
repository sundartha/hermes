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
const DECKE_CENT = 100;

Object.assign(process.env, BASE_ENV, {
  ...pgSpeicherUmgebung("postgres://reattach-auffrischung.invalid/hermes"),
  SESSION_SECRET: "x",
  DEFAULT_TENANT_BUDGET_CENTS: String(DECKE_CENT),
});

const pglite = await neuePglite();
const db = { query: (text, params) => pglite.query(text, params), exec: (sql) => pglite.exec(sql) };
poolAufPglite(db);
const { BOOTSTRAP_TENANT_ID, makePgStore, warteBis } = await import("../pg-helpers.js");
const store = await import("../../src/store.js");
await store.oeffneSpeicher();
store.load().numbers.push({ id: "num_reattach", ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active", providerNumberId: null });
store.save();
await store.drainFlushes();

const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});
const basis = `http://127.0.0.1:${server.address().port}`;

const andereInstanz = makePgStore({ withClient: (arbeit) => arbeit(db) });
await andereInstanz.init();

async function aktiverAnrufDerAnderenInstanz() {
  const anruf = andereInstanz.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID, maxDurationS: KURZE_HOECHSTDAUER_S });
  andereInstanz.markAnswered(anruf.id);
  await andereInstanz.save();
  await andereInstanz.drainFlushes();
  return anruf.id;
}

test("Ein Anruf unter der Kostendecke endet nach der Wiederanbindung ueber /voice/status nicht als Guthaben erschoepft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await aktiverAnrufDerAnderenInstanz();
  const antwort = await abrufMitFrist(`${basis}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await store.leseCallUngebunden(callId))?.status === "completed");
  assert.notEqual((await store.leseCallUngebunden(callId)).failureReason, "budget-exhausted");
});

test("Ein Anruf der anderen Instanz endet bei der Wiederanbindung als Guthaben erschoepft, wenn die andere Instanz die Decke gebucht hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await aktiverAnrufDerAnderenInstanz();
  const nutzung = andereInstanz.load().usage[BOOTSTRAP_TENANT_ID];
  nutzung.costCents += DECKE_CENT;
  await andereInstanz.save();
  const antwort = await abrufMitFrist(`${basis}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "in-progress" }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  await warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await store.leseCallUngebunden(callId))?.failureReason === "budget-exhausted");
  assert.notEqual((await store.leseCallUngebunden(callId)).status, "active");
});
