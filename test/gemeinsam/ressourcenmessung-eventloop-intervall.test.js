import { test } from "node:test";
import assert from "node:assert/strict";
import { monitorEventLoopDelay } from "node:perf_hooks";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { messwerte, startEmpfaenger, wert } from "./otlp-empfaenger.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
const EINE_STUNDE_MS = 3_600_000;
const BLOCKADE_MS = 1300;
const MAX_NAME = "hermes.eventloop.delay.max";
const ZEITGRENZE_MS = 120_000;

const eineRundeDerEreignisschleife = () => new Promise((weiter) => setImmediate(weiter));

async function bisDieMessungWiederLaeuft() {
  const takt = monitorEventLoopDelay();
  takt.enable();
  while (takt.count === 0) await eineRundeDerEreignisschleife();
  takt.disable();
}

function blockiere(dauerMs) {
  const ende = performance.now() + dauerMs;
  while (performance.now() < ende);
}

async function exportierterHoechstwert({ telemetrie, empfaenger }) {
  await bisDieMessungWiederLaeuft();
  await telemetrie.spuele();
  const werte = messwerte(empfaenger.exporte.at(-1));
  return wert(werte[MAX_NAME].punkte);
}

test("Ressourcenmessung S17: der Hoechstwert gilt je Exportintervall und faellt nach einer Blockade wieder", { timeout: ZEITGRENZE_MS }, async () => {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN, intervallMs: EINE_STUNDE_MS });
  try {
    await exportierterHoechstwert({ telemetrie, empfaenger });
    await bisDieMessungWiederLaeuft();
    blockiere(BLOCKADE_MS);
    await bisDieMessungWiederLaeuft();
    const nachDerBlockade = performance.now();
    const hoch = await exportierterHoechstwert({ telemetrie, empfaenger });
    const niedrig = await exportierterHoechstwert({ telemetrie, empfaenger });
    const vergangenMs = performance.now() - nachDerBlockade;

    assert.ok(hoch >= BLOCKADE_MS, `Export nach der Blockade: mindestens ${BLOCKADE_MS} ms erwartet, gemeldet ${hoch} ms`);
    assert.ok(
      niedrig <= vergangenMs,
      `Export danach: hoechstens ${vergangenMs} ms erwartet (so viel Zeit verging seit der Blockade), gemeldet ${niedrig} ms`,
    );
    assert.equal(empfaenger.exporte.length, 3, "nur die drei ausgeloesten Exporte kommen an, keiner nach Zeitplan");
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
});
