import { test } from "node:test";
import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import perfHooks from "node:perf_hooks";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { messwerte, startEmpfaenger, wert } from "./otlp-empfaenger.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
const EINE_STUNDE_MS = 3_600_000;
const NS_JE_MS = 1_000_000;
const MAX_NAME = "hermes.eventloop.delay.max";
const ZEITGRENZE_MS = 120_000;

function gestellterVerzug(t) {
  const histogramm = Object.assign(perfHooks.createHistogram(), { enable: () => true, disable: () => true });
  t.mock.method(perfHooks, "monitorEventLoopDelay", () => histogramm);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return (verzugMs) => histogramm.record(verzugMs * NS_JE_MS);
}

async function exportierterHoechstwertMs({ telemetrie, empfaenger }) {
  await telemetrie.spuele();
  const werte = messwerte(empfaenger.exporte.at(-1));
  return Math.round(wert(werte[MAX_NAME].punkte));
}

test("Ressourcenmessung S17: der Hoechstwert gilt je Exportintervall und faellt nach einer Blockade wieder", { timeout: ZEITGRENZE_MS }, async (t) => {
  const verzug = gestellterVerzug(t);
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN, intervallMs: EINE_STUNDE_MS });
  try {
    verzug(1300);
    assert.equal(await exportierterHoechstwertMs({ telemetrie, empfaenger }), 1300);
    verzug(10);
    assert.equal(await exportierterHoechstwertMs({ telemetrie, empfaenger }), 10);
    assert.equal(empfaenger.exporte.length, 2, "nur die zwei ausgeloesten Exporte kommen an, keiner nach Zeitplan");
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
});
