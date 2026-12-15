import { test } from "node:test";
import assert from "node:assert/strict";

import { e164Endung } from "../../src/elevenlabs/inbound-path-decision.ts";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, TELNYX_TEST_SIGNATURE_HEADERS, TELNYX_TEST_TENANT_NUMBER, postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_BAD_REQUEST = 400;
const KOSTENDECKE_ERREICHT_ENV = Object.freeze({ MAX_BUDGET_EUR: "0" });
const ZEILEN_TRENNER = "\n";
const NUMMER_DE = Object.freeze({ nummer: TELNYX_TEST_TENANT_NUMBER, sprache: "de" });

const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE e164 = $1 RETURNING id";

async function starteMitNummernsprache(optionen, { nummer, sprache }) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    const { rows } = await gesaet.sql(NUMMERNSPRACHE_SQL, [nummer, sprache]);
    assert.equal(rows.length, 1, `Nummer ${nummer} traegt die Sprache ${sprache}`);
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

async function mitServer(optionen, lauf) {
  const srv = await starteMitNummernsprache(optionen, NUMMER_DE);
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const zeilenMit = (srv, marke) => srv.stdout.split(ZEILEN_TRENNER).filter((zeile) => zeile.includes(marke));
const alsRegex = (text) => new RegExp(text.replaceAll(/[[\]]/g, String.raw`\$&`));

test("Kostendecke erreicht: eine Logzeile mit Grund und Endung der Nummer, nie die volle Nummer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const optionen = { seed: seedWithTelnyxNumber(), env: KOSTENDECKE_ERREICHT_ENV };
  await mitServer(optionen, async (srv) => {
    const res = await postTelnyxIncoming(srv);
    assert.match(res.headers.get("content-type"), /^text\/xml/);
    assert.match(await res.text(), /<Hangup\/>/);
    const erwartet = `[inbound] kostendecke to=${e164Endung(TELNYX_TEST_TENANT_NUMBER)}`;
    await srv.warteBis(t, () => alsRegex(erwartet).test(srv.stdout));
    assert.equal(zeilenMit(srv, "[inbound] kostendecke").length, 1);
    assert.ok(!srv.stdout.includes(TELNYX_TEST_TENANT_NUMBER), "keine volle Nummer im Log");
  });
});

test("Wiederholte Zustellung desselben Anrufs: Logzeile mit Weg und Art", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ seed: seedWithTelnyxNumber() }, async (srv) => {
    await postTelnyxIncoming(srv, { callSid: "CAwiederholt" });
    await postTelnyxIncoming(srv, { callSid: "CAwiederholt" });
    await srv.warteBis(t, () => /\[webhook-idempotenz\] wiederholte_zustellung weg=incoming art=antwort_wiederholt/.test(srv.stdout));
    assert.equal(zeilenMit(srv, "wiederholte_zustellung weg=incoming").length, 1);
  });
});

test("Wiederholung nach Neustart: Logzeile mit Art keepalive", { timeout: ZEITGRENZE_MS }, async (t) => {
  const erster = await starteMitNummernsprache({ seed: seedWithTelnyxNumber() }, NUMMER_DE);
  let srv;
  try {
    await postTelnyxIncoming(erster, { callSid: "CAneustart" });
    srv = await erster.neustart();
  } finally {
    if (!srv) await erster.stop();
  }
  try {
    await postTelnyxIncoming(srv, { callSid: "CAneustart" });
    await srv.warteBis(t, () => /\[webhook-idempotenz\] wiederholte_zustellung weg=incoming art=keepalive/.test(srv.stdout));
    assert.equal(zeilenMit(srv, "art=keepalive").length, 1);
  } finally {
    await srv.stop();
  }
});

test("Unlesbarer Body an /voice/incoming: Antwort 400 und Logzeile mit Status und Typ", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ seed: seedWithTelnyxNumber() }, async (srv) => {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      headers: { ...TELNYX_TEST_SIGNATURE_HEADERS, "Content-Type": "application/json" },
      body: "{kaputt",
    });
    assert.equal(res.status, HTTP_BAD_REQUEST);
    await srv.warteBis(t, () => /\[voice\] body_abgelehnt status=400 typ=entity\.parse\.failed/.test(srv.stdout));
    assert.equal(zeilenMit(srv, "[voice] body_abgelehnt").length, 1);
  });
});

test("Body mit kaputter Kompression an /voice/incoming: Antwort 400, Logzeile mit Typ unbekannt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ seed: seedWithTelnyxNumber() }, async (srv) => {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      headers: {
        ...TELNYX_TEST_SIGNATURE_HEADERS,
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Encoding": "gzip",
      },
      body: "kein gzip",
    });
    assert.equal(res.status, HTTP_BAD_REQUEST);
    await srv.warteBis(t, () => /\[voice\] body_abgelehnt status=400 typ=unbekannt/.test(srv.stdout));
    assert.equal(zeilenMit(srv, "[voice] body_abgelehnt").length, 1);
  });
});

const EL_ALLOWLIST_ENV = Object.freeze({
  ELEVENLABS_INBOUND_ENABLED: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
});

const postVoice = (srv, pfad, body) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams(body),
  });

test("Wiederholter Rueckfall und wiederholtes SIP-Bein: Logzeile mit dem Weg des Webhooks", { timeout: ZEITGRENZE_MS }, async (t) => {
  const optionen = { seed: seedWithTelnyxNumber(), env: EL_ALLOWLIST_ENV };
  await mitServer(optionen, async (srv) => {
    await postTelnyxIncoming(srv, { callSid: "CArunde" });
    const [{ id: callId }] = (await srv.leseSpeicher()).calls;
    const rueckfall = `/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`;
    await postVoice(srv, rueckfall, { Quelle: "rueckfall" });
    await postVoice(srv, rueckfall, { Quelle: "rueckfall" });
    const bein = `/voice/el-bein?callId=${callId}`;
    await postVoice(srv, bein, { CallStatus: "ringing" });
    await postVoice(srv, bein, { CallStatus: "ringing" });
    await srv.warteBis(t, () => /wiederholte_zustellung weg=el-bein art=antwort_wiederholt/.test(srv.stdout));
    await srv.warteBis(t, () => /wiederholte_zustellung weg=el-rueckfall art=antwort_wiederholt/.test(srv.stdout));
    assert.equal(zeilenMit(srv, "wiederholte_zustellung weg=el-rueckfall").length, 1);
    assert.equal(zeilenMit(srv, "wiederholte_zustellung weg=el-bein").length, 1);
  });
});

test("Anfrage an einen Voice-Pfad ohne Route: die Antwortzeile nennt ohne-route, der Server laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ seed: seedWithTelnyxNumber() }, async (srv) => {
    const res = await postVoice(srv, "/voice/gibt-es-nicht", { Quelle: "ohne-route" });
    assert.ok(res.status >= HTTP_BAD_REQUEST);
    await srv.warteBis(t, () => /\[voice-antwort\] weg=ohne-route ms=\d+ status=\d+ ende=beendet/.test(srv.stdout));
    const danach = await postTelnyxIncoming(srv, { callSid: "CAnachohneroute" });
    assert.equal(danach.status, HTTP_OK);
  });
});

test("Jede Antwort der Voice-Webhooks: eine Logzeile mit Dauer, Status und Ende", { timeout: ZEITGRENZE_MS }, async (t) => {
  const optionen = { seed: seedWithTelnyxNumber(), env: EL_ALLOWLIST_ENV };
  await mitServer(optionen, async (srv) => {
    await postTelnyxIncoming(srv, { callSid: "CAdauer" });
    const [{ id: callId }] = (await srv.leseSpeicher()).calls;
    await postVoice(srv, `/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, { Quelle: "dauer" });
    await srv.warteBis(t, () => new RegExp(String.raw`\[voice-antwort\] weg=/voice/incoming ms=\d+ status=${HTTP_OK} ende=beendet`).test(srv.stdout));
    await srv.warteBis(t, () => new RegExp(String.raw`\[voice-antwort\] weg=/voice/el-rueckfall ms=\d+ status=${HTTP_OK} ende=beendet`).test(srv.stdout));
    assert.equal(zeilenMit(srv, "[voice-antwort] weg=/voice/incoming").length, 1);
    assert.equal(zeilenMit(srv, "[voice-antwort] weg=/voice/el-rueckfall").length, 1);
    assert.ok(!srv.stdout.includes(TELNYX_TEST_TENANT_NUMBER), "keine volle Nummer im Log");
  });
});
