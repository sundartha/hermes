import { test } from "node:test";
import assert from "node:assert/strict";
import { monitorEventLoopDelay } from "node:perf_hooks";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { warteBis } from "../pg-helpers.js";
import { messwerte, startEmpfaenger, wert } from "./otlp-empfaenger.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
const EXPORT_INTERVALL_MS = 500;
const MAX_EVENTLOOP_MS = 1000;
const BLOCKADE_MS = 1300;
const MAX_NAME = "hermes.eventloop.delay.max";
const ZEITGRENZE_MS = 120_000;

const maxVon = (werte) => werte[MAX_NAME] && wert(werte[MAX_NAME].punkte);

function passenderExport({ exporte }, pruefung, ab) {
  const neueWerte = exporte.slice(ab).map(messwerte);
  return neueWerte.findLast(pruefung);
}

const exportMit = (t, { empfaenger, ab = 0 }, pruefung) =>
  warteBis(t, { quellen: [empfaenger.ereignisse] }, () => passenderExport(empfaenger, pruefung, ab));

const eineRundeDerEreignisschleife = () => new Promise((weiter) => setImmediate(weiter));

async function bisDieMessungWiederLaeuft() {
  const takt = monitorEventLoopDelay();
  takt.enable();
  while (takt.count === 0) await eineRundeDerEreignisschleife();
  takt.disable();
}

test("Ressourcenmessung S17: der Hoechstwert gilt je Exportintervall und faellt nach einer Blockade wieder", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    token: TOKEN,
    intervallMs: EXPORT_INTERVALL_MS,
  });
  try {
    await exportMit(t, { empfaenger }, maxVon);
    await bisDieMessungWiederLaeuft();
    const ende = performance.now() + BLOCKADE_MS;
    while (performance.now() < ende);
    const hoch = await exportMit(t, { empfaenger }, (m) => maxVon(m) > MAX_EVENTLOOP_MS);
    assert.ok(maxVon(hoch) > MAX_EVENTLOOP_MS);
    const danach = empfaenger.exporte.length;
    const niedrig = await exportMit(t, { empfaenger, ab: danach }, (m) => maxVon(m) <= MAX_EVENTLOOP_MS);
    assert.ok(maxVon(niedrig) <= MAX_EVENTLOOP_MS);
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
});
