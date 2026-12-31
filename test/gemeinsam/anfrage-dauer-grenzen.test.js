import assert from "node:assert/strict";
import { test } from "node:test";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { starteTelemetrie, anbieterMesser } from "../../src/utils/telemetrie.ts";

const ANFRAGE_DAUER = "hermes.http.server.duration";
const ANBIETER_DAUER = "hermes.anbieter.dauer";
const ANFRAGE_GRENZEN = [10, 20, 30, 50, 100, 250, 500, 1000, 2500, 10000];
const ANBIETER_GRENZEN = [10, 50, 100, 250, 500, 1000, 2500, 10000];
const DAUER_ZWISCHEN_20_UND_30_MS = 25;

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: "123456",
    token: TOKEN,
    instanzKennung: "instanz-grenzen",
    version: "v-grenzen",
  });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

const metrikenVon = (exporte) =>
  exporte
    .flatMap((e) => e.resourceMetrics)
    .flatMap((r) => r.scopeMetrics)
    .flatMap((s) => s.metrics);

const histogramme = (exporte, name) => {
  const passende = metrikenVon(exporte).filter((m) => m.name === name);
  return passende.flatMap((m) => m.histogram.dataPoints);
};

test("Anfrage-Dauer: das Histogramm zaehlt in ms und hat zusaetzlich die Grenzen 20 und 30 ms", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    telemetrie.messeAnfrage({ route: "/x", method: "GET", status: 200, dauerMs: DAUER_ZWISCHEN_20_UND_30_MS });
    await telemetrie.spuele();
    const dauer = metrikenVon(empfaenger.exporte).find((m) => m.name === ANFRAGE_DAUER);
    assert.equal(dauer.unit, "ms");
    const [punkt] = dauer.histogram.dataPoints;
    assert.deepEqual(punkt.explicitBounds, ANFRAGE_GRENZEN);
  });
});

test("Anbieter-Dauer: das Histogramm behaelt seine acht Grenzen", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    anbieterMesser.messeAnbieter({ anbieter: "telnyx", vorgang: "sms", ergebnis: "ok", dauerMs: DAUER_ZWISCHEN_20_UND_30_MS });
    await telemetrie.spuele();
    const [punkt] = histogramme(empfaenger.exporte, ANBIETER_DAUER);
    assert.deepEqual(punkt.explicitBounds, ANBIETER_GRENZEN);
  });
});
