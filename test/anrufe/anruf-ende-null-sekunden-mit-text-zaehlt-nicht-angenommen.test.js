import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;
const MS_JE_S = 1000;
const HTTP_OK = 200;
const ENDE = "hermes.call.ended";
const EL_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_API_KEY: "el-ende-schluessel",
  METRIKEN_OTLP_TOKEN: TOKEN,
  METRIKEN_INTERVALL_MS: "50",
};

const labelsVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const punkteVon = (metrik) => metrik.sum.dataPoints;
const endeSummen = (export_) =>
  metrikenVon(export_)
    .filter((m) => m.name === ENDE && m.sum)
    .flatMap(punkteVon)
    .map((p) => ({ labels: labelsVon(p), wert: Number(p.asInt ?? p.asDouble) }));

const gespeicherterAnruf = async (srv, callId) => {
  const stand = await srv.leseSpeicher();
  return stand.calls.find((c) => c.id === callId);
};

const endeExportBis = (t, empfaenger) =>
  warteBis(t, { quellen: [empfaenger.ereignisse] }, () => empfaenger.exporte.map(endeSummen).findLast((punkte) => punkte.length > 0));

test("Anruf-Ende: 0 s Anbieterdauer mit gesprochenem Text bleibt completed, zaehlt aber als failed no-answer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraech = {
    conversation_id: "conv_text",
    status: "done",
    transcript: [{ role: "agent", message: "Hallo, hier ist die KI." }],
    analysis: null,
    metadata: { call_duration_secs: 0, error: null },
  };
  const anbieter = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(gespraech));
  });
  await new Promise((resolve) => anbieter.listen(0, "127.0.0.1", resolve));
  const empfaenger = await startEmpfaenger();
  const vorher = new Date(Date.now() - 5 * MS_JE_S).toISOString();
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...EL_ENV,
      ELEVENLABS_API_BASE: `http://127.0.0.1:${anbieter.address().port}`,
      METRIKEN_OTLP_URL: empfaenger.url,
      FRISTEN_TAKT_MS: "40",
    },
    seed: seedState({
      calls: [
        seedCall({
          id: "text",
          provider: "telnyx",
          startedAt: vorher,
          answeredAt: vorher,
          fristAbfrageAt: vorher,
          maxDurationS: 3600,
          elevenlabsConversationId: "conv_text",
        }),
      ],
    }),
  });
  try {
    const punkte = await endeExportBis(t, empfaenger);
    const anruf = await srv.warteBis(t, async () => {
      const gelesen = await gespeicherterAnruf(srv, "text");
      return gelesen?.status !== "active" && gelesen;
    });
    assert.equal(anruf.status, "completed", "Endstatus des Anrufs, in dem die KI gesprochen hat");
    assert.deepEqual(punkte, [{ labels: { direction: "outbound", ergebnis: "failed", grund: "no-answer" }, wert: 1 }]);
  } finally {
    await srv.stop();
    await empfaenger.stop();
    await new Promise((resolve) => anbieter.close(resolve));
  }
});
