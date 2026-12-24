import { test, mock } from "node:test";
import assert from "node:assert/strict";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { BOOTSTRAP_TENANT_ID, makePgTestStore, warteBis } from "../pg-helpers.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";

const EXPORT_INTERVALL_MS = 50;
const ZEITGRENZE_MS = 120_000;
const NAME = "hermes.store.save.duration";
const GRENZEN = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const ZWANZIG_MS = 20;
const ZWEI_SEKUNDEN_MS = 2000;

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const histogrammPunkte = (export_) =>
  metrikenVon(export_)
    .filter((m) => m.name === NAME && m.histogram)
    .flatMap((m) => m.histogram.dataPoints);

async function messe(t, dauernMs) {
  const empfaenger = await startEmpfaenger();
  const warnungen = mock.method(console, "warn", () => {});
  let versatz = 0;
  const basis = performance.now();
  const uhr = mock.method(performance, "now", () => basis + versatz);
  const { store, runner } = await makePgTestStore();
  const { id: callId } = store.createCall({ direction: "outbound", from: "+4930555000442", to: "+4915112340042", goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
  await store.persistCall(callId);
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN, intervallMs: EXPORT_INTERVALL_MS });
  const echterLauf = runner.withClient;
  try {
    for (const dauer of dauernMs) {
      runner.withClient = (fn) => {
        versatz += dauer;
        return echterLauf(fn);
      };
      await store.recordFailureReason(callId, "kein-anschluss");
    }
    return await warteBis(t, { quellen: [empfaenger.ereignisse] }, () =>
      empfaenger.exporte.flatMap(histogrammPunkte).findLast((p) => Number(p.count) >= dauernMs.length),
    );
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
    uhr.mock.restore();
    warnungen.mock.restore();
  }
}

const eimer = (punkt) => punkt.bucketCounts.map(Number);

test("Speichern-Dauer: eine Messung von 20 ms liegt im Eimer über 0,01 bis 0,025 Sekunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const punkt = await messe(t, [ZWANZIG_MS]);
  assert.deepEqual(punkt.explicitBounds, GRENZEN);
  assert.deepEqual(eimer(punkt), [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("Speichern-Dauer: 20 ms und 2 s landen in verschiedenen Eimern", { timeout: ZEITGRENZE_MS }, async (t) => {
  const punkt = await messe(t, [ZWANZIG_MS, ZWEI_SEKUNDEN_MS]);
  assert.deepEqual(eimer(punkt), [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0]);
});
