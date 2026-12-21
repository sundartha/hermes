import assert from "node:assert/strict";
import { test } from "node:test";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";

const ANFRAGE_DAUER = "hermes.http.server.duration";
const ANFRAGE_GRENZEN = [10, 20, 30, 50, 100, 250, 500, 1000, 2500, 10000];
const ZEITLICHKEIT_KUMULIERT = 2;
const DAUER_ZWISCHEN_20_UND_30_MS = 25;
const ANFRAGE = { route: "/x", method: "GET", status: 200, dauerMs: DAUER_ZWISCHEN_20_UND_30_MS };

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: "123456",
    token: TOKEN,
    instanzKennung: "instanz-kumuliert",
    version: "v-kumuliert",
  });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);

function anfrageHistogramm(export_) {
  const metrik = metrikenVon(export_).find((m) => m.name === ANFRAGE_DAUER);
  return metrik.histogram;
}

test("Anfrage-Dauer: nach zwei Exporten mit je einer gleichen Anfrage kommt das Histogramm kumuliert mit 2 Anfragen an", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    telemetrie.messeAnfrage(ANFRAGE);
    await telemetrie.spuele();
    telemetrie.messeAnfrage(ANFRAGE);
    await telemetrie.spuele();
    const histogramm = anfrageHistogramm(empfaenger.exporte.at(-1));
    assert.equal(histogramm.aggregationTemporality, ZEITLICHKEIT_KUMULIERT, "Histogramm wird kumuliert exportiert");
    assert.equal(histogramm.dataPoints.length, 1, "beide gleichen Anfragen ergeben genau einen Datenpunkt");
    const [punkt] = histogramm.dataPoints;
    assert.equal(Number(punkt.count), 2, "der zweite Export zaehlt die Anfragen beider Exporte");
    assert.deepEqual(punkt.explicitBounds, ANFRAGE_GRENZEN);
  });
});
