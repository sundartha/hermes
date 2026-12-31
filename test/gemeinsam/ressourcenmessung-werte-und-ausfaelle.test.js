import { test, mock } from "node:test";
import assert from "node:assert/strict";
import perfHooks from "node:perf_hooks";
import { syncBuiltinESMExports } from "node:module";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { messwerte, startEmpfaenger, warteAufExport, wert } from "./otlp-empfaenger.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
const EXPORT_INTERVALL_MS = 50;
const P99_NS = 5_000_000;
const MAX_NS = 7_000_000;
const NAMEN = {
  p99: "hermes.eventloop.delay.p99",
  max: "hermes.eventloop.delay.max",
  offen: "hermes.db.pool.open",
  wartend: "hermes.db.pool.waiting",
};
const ECHTES = perfHooks.monitorEventLoopDelay;
const POOL = () => ({ offen: 3, wartend: 2 });
const ZEITGRENZE_MS = 120_000;

const falschesHistogramm = ({ count = 3, percentile = () => P99_NS } = {}) => ({
  count,
  max: MAX_NS,
  percentile,
  enable() {},
  disable() {},
  reset() {},
});

function ersetzeZaehler(erzeuger) {
  perfHooks.monitorEventLoopDelay = erzeuger;
  syncBuiltinESMExports();
}

async function mitMessung(optionen, lauf) {
  const empfaenger = await startEmpfaenger();
  const warnungen = mock.method(console, "warn", () => {});
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    token: TOKEN,
    intervallMs: EXPORT_INTERVALL_MS,
    ...optionen,
  });
  try {
    return await lauf({ empfaenger, telemetrie, meldungen: () => warnungen.mock.calls.map((a) => a.arguments[0]) });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
    warnungen.mock.restore();
    ersetzeZaehler(ECHTES);
  }
}

const alleNamen = (empfaenger) => new Set(empfaenger.exporte.flatMap((e) => Object.keys(messwerte(e))));

test("Ressourcenmessung S17: Werte, Einheiten und Namen der Messpunkte stimmen genau", { timeout: ZEITGRENZE_MS }, async (t) => {
  ersetzeZaehler(() => falschesHistogramm());
  await mitMessung({ poolZustand: POOL }, async ({ empfaenger }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[NAMEN.p99] && m[NAMEN.max] && m[NAMEN.offen] && m[NAMEN.wartend], { t });
    assert.equal(wert(werte[NAMEN.p99].punkte), P99_NS / 1e6);
    assert.equal(wert(werte[NAMEN.max].punkte), MAX_NS / 1e6);
    assert.equal(werte[NAMEN.p99].einheit, "ms");
    assert.equal(werte[NAMEN.max].einheit, "ms");
    assert.equal(wert(werte[NAMEN.offen].punkte), 3);
    assert.equal(wert(werte[NAMEN.wartend].punkte), 2);
  });
});

test("Ressourcenmessung S17: ohne Messungen im Intervall gibt es keinen Event-Loop-Wert", { timeout: ZEITGRENZE_MS }, async (t) => {
  ersetzeZaehler(() => falschesHistogramm({ count: 0 }));
  await mitMessung({ poolZustand: POOL }, async ({ empfaenger }) => {
    await warteAufExport(empfaenger, (m) => m[NAMEN.offen], { t });
    const namen = alleNamen(empfaenger);
    assert.ok(!namen.has(NAMEN.p99));
    assert.ok(!namen.has(NAMEN.max));
  });
});

test("Ressourcenmessung S19: ohne Pool-Zustand gibt es keine Pool-Messwerte und keine Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  ersetzeZaehler(() => falschesHistogramm());
  await mitMessung({}, async ({ empfaenger, meldungen }) => {
    await warteAufExport(empfaenger, (m) => m[NAMEN.p99], { t });
    await warteAufExport(empfaenger, (m) => m[NAMEN.p99], { ab: empfaenger.exporte.length, t });
    const namen = alleNamen(empfaenger);
    assert.ok(!namen.has(NAMEN.offen));
    assert.ok(!namen.has(NAMEN.wartend));
    assert.deepEqual(meldungen(), []);
  });
});

test("Ressourcenmessung B4: lässt sich der Zustand des Pools nicht lesen, kommt der Event-Loop-Wert trotzdem an", { timeout: ZEITGRENZE_MS }, async (t) => {
  ersetzeZaehler(() => falschesHistogramm());
  let gelesen = false;
  const nurBeimEinschaltenLesbar = () => {
    if (gelesen) throw new Error("Pool kaputt");
    gelesen = true;
    return { offen: 1, wartend: 0 };
  };
  await mitMessung({ poolZustand: nurBeimEinschaltenLesbar }, async ({ empfaenger }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[NAMEN.p99], { ab: 1, t });
    assert.equal(wert(werte[NAMEN.p99].punkte), P99_NS / 1e6);
    assert.equal(werte[NAMEN.offen], undefined, "der unlesbare Pool liefert keinen Wert");
  });
});

test("Ressourcenmessung B4: scheitert die Event-Loop-Messung, wird der Pool weiter gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const percentile = () => {
    throw new Error("Messung kaputt");
  };
  ersetzeZaehler(() => falschesHistogramm({ percentile }));
  await mitMessung({ poolZustand: POOL }, async ({ empfaenger }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[NAMEN.offen], { ab: 1, t });
    assert.equal(wert(werte[NAMEN.offen].punkte), 3);
    assert.equal(werte[NAMEN.p99], undefined, "die gescheiterte Messung liefert keinen Wert");
  });
});

test("Ressourcenmessung B4: lässt sich die Betriebsmessung nicht einschalten, bleiben die übrigen Messwerte an, und Hermes lässt sich stoppen", async () => {
  ersetzeZaehler(() => {
    throw new Error("kein Zaehler");
  });
  await mitMessung({ poolZustand: POOL }, async ({ telemetrie }) => {
    assert.equal(telemetrie.aktiv, true);
    await assert.doesNotReject(telemetrie.stoppe());
  });
});
