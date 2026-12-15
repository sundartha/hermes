import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import {
  TELNYX_TEST_SIGNATURE_HEADERS,
  TELNYX_TEST_TENANT_NUMBER,
  seedCall,
  seedState,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const SONDEN_URL = pathToFileURL(createRequire(import.meta.url).resolve("@opentelemetry/sdk-metrics")).href;
const SONDE = [
  `const { MeterProvider } = await import(${JSON.stringify(SONDEN_URL)});`,
  "const echt = MeterProvider.prototype.getMeter;",
  "MeterProvider.prototype.getMeter = function (...args) {",
  "  const meter = echt.apply(this, args);",
  "  const wirf = () => { process.stdout.write('[meter-sonde] messen wirft\\n'); throw new Error('meter kaputt'); };",
  "  const zaehler = meter.createCounter.bind(meter);",
  "  meter.createCounter = (...a) => { const z = zaehler(...a); z.add = wirf; return z; };",
  "  const histogramm = meter.createHistogram.bind(meter);",
  "  meter.createHistogram = (...a) => { const h = histogramm(...a); h.record = wirf; return h; };",
  "  return meter;",
  "};",
].join("\n");

const ANRUF = "call_wirft";
const ZEITGRENZE_MS = 120_000;
const NUMMERNSPRACHE = "de";
const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $1 WHERE e164 = $2 RETURNING id";
const EINE_ZEILE = 1;

const gespeicherterAnruf = async (srv, callId) => {
  const stand = await srv.leseSpeicher();
  return stand.calls.find((c) => c.id === callId);
};

async function starteMitNummernsprache(optionen) {
  const srv = await starteHermesAufPglite(optionen);
  try {
    const gesetzt = await srv.sql(NUMMERNSPRACHE_SQL, [NUMMERNSPRACHE, TELNYX_TEST_TENANT_NUMBER]);
    assert.equal(gesetzt.rows.length, EINE_ZEILE, "Nummernsprache steht an der Nummer");
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
  return srv;
}

test("Anrufende-Messung S6b: werfende Messung aendert Status und Abrechnung nicht, Sonden-Zeile wird abgewartet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = seedCall({
    id: ANRUF,
    direction: "outbound",
    twilioSid: `CA${ANRUF}`,
    from: "+4915255555555",
    to: "+4915112345678",
    answeredAt: "2026-01-01T00:00:00.000Z",
    maxDurationS: 600,
  });
  const srv = await starteMitNummernsprache({
    seed: seedState({ ...seedWithTelnyxNumber(), calls: [anruf] }),
    env: {
      ALLOWED_COUNTRY_CODES: "+49",
      FAKE_ORIGINATE: "true",
      ELEVENLABS_OUTBOUND_ENABLED: "false",
      PRECALL_BRIEFING_ENABLED: "false",
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_OTLP_URL: "http://127.0.0.1:9",
      METRIKEN_INTERVALL_MS: "50",
      NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SONDE)}`,
    },
  });
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF}`, {
      method: "POST",
      headers: TELNYX_TEST_SIGNATURE_HEADERS,
      body: new URLSearchParams({ CallSid: `CA${ANRUF}`, CallStatus: "completed" }),
    });
    assert.equal(antwort.status, 200);
    await srv.warteBis(t, async () => (await gespeicherterAnruf(srv, ANRUF))?.billedAt);
    await srv.warteBis(t, () => /\[meter-sonde\] messen wirft/.test(srv.stdout));
    await srv.warteBis(t, () => /\[betriebsmessung\] anruf_ende fehlgeschlagen/.test(srv.stdout));
    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === ANRUF);
    assert.equal(call.status, "completed");
    assert.ok(call.billedAt);
  } finally {
    await srv.stop();
  }
});
