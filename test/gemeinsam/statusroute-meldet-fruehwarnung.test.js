import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { logBis } from "./log-bis.mjs";
import { bearer, SCHLUESSEL, STATUS_PATH } from "./statusroute-hilfe.mjs";

const HTTP_OK = 200;
const MS_PER_MINUTE = 60_000;
const LAUFZEIT_S = 1800;
const NACHGETRAGEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'active', '+4930555000401', '+4915112345678', 'Testziel', $4, ${LAUFZEIT_S}, 'telnyx')`;
const LESEN_ENTZIEHEN_SQL = "REVOKE SELECT ON call FROM hermes_dienst";
const ENV = { HERMES_STATUS_TOKEN: SCHLUESSEL, SKIP_TWILIO_SIGNATURE_CHECK: "false" };

function aktiverAnruf(id, alterMinuten) {
  const start = new Date(Date.now() - alterMinuten * MS_PER_MINUTE).toISOString();
  return seedCall({ id, maxDurationS: LAUFZEIT_S, startedAt: start, answeredAt: start });
}

async function status(server) {
  const antwort = await abrufMitFrist(`${server.localUrl}${STATUS_PATH}`, { headers: { authorization: bearer(SCHLUESSEL) } });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

async function healthz(server) {
  const antwort = await abrufMitFrist(`${server.localUrl}/healthz`);
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

async function fremderWebhook(server) {
  const antwort = await abrufMitFrist(`${server.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: "CAfremd", From: "+4915112345678", To: "+4915112345679" }),
  });
  assert.equal(antwort.status, 403);
}

async function mitServer(optionen, arbeit) {
  const server = await starteHermesAufPglite({ env: ENV, ...optionen });
  try {
    return await arbeit(server);
  } finally {
    await server.stop();
  }
}

test("Status zaehlt abgewiesene Webhooks: Start 0, jeder 403 zaehlt einen", () =>
  mitServer({}, async (server) => {
    assert.equal((await status(server)).webhooksAbgewiesen, 0);
    await fremderWebhook(server);
    assert.equal((await status(server)).webhooksAbgewiesen, 1);
    await fremderWebhook(server);
    assert.equal((await status(server)).webhooksAbgewiesen, 2);
    assert.equal((await status(server)).webhooksAbgewiesen, 2);
  }));

test("Status zaehlt einen aktiven Anruf von 21 Minuten als ueber der Hoechstdauer", () =>
  mitServer({ seed: { calls: [aktiverAnruf("call_alt", 21)] } }, async (server) => {
    assert.equal((await status(server)).anrufeUeberHoechstdauer, 1);
  }));

test("Status zaehlt einen aktiven Anruf von 19 Minuten nicht", () =>
  mitServer({ seed: { calls: [aktiverAnruf("call_jung", 19)] } }, async (server) => {
    assert.equal((await status(server)).anrufeUeberHoechstdauer, 0);
  }));

test("Status zaehlt einen beendeten Anruf von 21 Minuten nicht", () =>
  mitServer(
    { seed: { calls: [{ ...aktiverAnruf("call_fertig", 21), status: "completed", endedAt: new Date().toISOString() }] } },
    async (server) => {
      assert.equal((await status(server)).anrufeUeberHoechstdauer, 0);
    },
  ));

test("Healthz bleibt bei 0 und 0 unveraendert", () =>
  mitServer({}, async (server) => {
    const koerper = await healthz(server);
    assert.deepEqual(Object.keys(koerper).sort(), ["commit", "instanz", "ok"]);
    assert.equal(koerper.ok, true);
    assert.equal(server.stdout.includes("[fruehwarnung]"), false);
  }));

test("Healthz nennt abgewiesene Webhooks und loggt die Fruehwarnung", () =>
  mitServer({}, async (server) => {
    await fremderWebhook(server);
    const koerper = await healthz(server);
    assert.equal(koerper.webhooksAbgewiesen, 1);
    assert.equal("anrufeUeberHoechstdauer" in koerper, false);
    await logBis(server, "[fruehwarnung] webhooksAbgewiesen=1 anrufeUeberHoechstdauer=0");
  }));

test("Healthz nennt Anrufe ueber der Hoechstdauer und loggt die Fruehwarnung", () =>
  mitServer({ seed: { calls: [aktiverAnruf("call_alt", 21)] } }, async (server) => {
    const koerper = await healthz(server);
    assert.equal(koerper.anrufeUeberHoechstdauer, 1);
    assert.equal("webhooksAbgewiesen" in koerper, false);
    await logBis(server, "[fruehwarnung] webhooksAbgewiesen=0 anrufeUeberHoechstdauer=1");
  }));

async function anrufNurInDerDatenbank(server, id, alterMinuten) {
  const { tenantId, startedAt } = aktiverAnruf(id, alterMinuten);
  await server.sql(NACHGETRAGEN_SQL, [id, tenantId, `tok_${id}`, startedAt]);
}

test("Frühwarnung liest die Datenbank höchstens einmal je 30 Sekunden: ein gleich danach eingetragener Anruf zählt noch nicht", () =>
  mitServer({ seed: { calls: [aktiverAnruf("call_alt", 21)] } }, async (server) => {
    assert.equal((await status(server)).anrufeUeberHoechstdauer, 1, "Status zählt den Anruf, der nur in der Datenbank steht");
    await anrufNurInDerDatenbank(server, "call_spaeter", 25);
    assert.equal((await status(server)).anrufeUeberHoechstdauer, 1, "kein zweites Lesen innerhalb von 30 Sekunden");
    assert.equal((await healthz(server)).anrufeUeberHoechstdauer, 1, "Healthz teilt den gelesenen Stand");
  }));

test("Frühwarnung: Lesefehler lässt Healthz grün, zählt den eigenen Spiegel und loggt den Grund", () =>
  mitServer({ seed: { calls: [aktiverAnruf("call_alt", 21)] } }, async (server) => {
    await server.sql(LESEN_ENTZIEHEN_SQL);
    const koerper = await healthz(server);
    assert.equal(koerper.ok, true);
    assert.equal("anrufeUeberHoechstdauer" in koerper, false);
    await assert.doesNotReject(
      logBis(server, "[fruehwarnung] Anrufe nicht lesbar (Fehler): "),
      "Log nennt den Lesefehler der Frühwarnung",
    );
  }));
