import assert from "node:assert/strict";
import { test } from "node:test";

import { messeAnrufEnde } from "../../src/utils/betriebsmessung.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { OTLP_MESSWERTE_TOKEN } from "./erfundene-geheimnisse.js";
import { metrikenVon, startEmpfaenger } from "./otlp-empfaenger.js";

const ANRUF = { richtung: "inbound", ergebnis: "completed", grund: "keiner", dauerS: 600, annahmeS: 4 };

async function punktNachAnruf(name) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, benutzer: "123456", token: OTLP_MESSWERTE_TOKEN });
  try {
    messeAnrufEnde(ANRUF);
    await telemetrie.spuele();
    const { histogram } = metrikenVon(empfaenger.exporte.at(-1)).find((metrik) => metrik.name === name);
    const [punkt] = histogram.dataPoints;
    return { grenzen: punkt.explicitBounds, eimer: punkt.bucketCounts.map(Number) };
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

test("Annahmezeit: ein nach 4 Sekunden angenommener Anruf zählt bis 5 Sekunden, und oberhalb von 100 Sekunden wird nicht weiter unterteilt", async () => {
  assert.deepEqual(await punktNachAnruf("hermes.call.answer_time"), {
    grenzen: [5, 10, 25, 50, 75, 100],
    eimer: [1, 0, 0, 0, 0, 0, 0],
  });
});

test("Gesprächsdauer: ein Anruf von 10 Minuten zählt zwischen 500 und 750 Sekunden, und oberhalb von 5000 Sekunden wird nicht weiter unterteilt", async () => {
  assert.deepEqual(await punktNachAnruf("hermes.call.duration"), {
    grenzen: [5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000],
    eimer: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
  });
});
