import assert from "node:assert/strict";
import { test, mock } from "node:test";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { starteTelemetrie, anbieterMesser, anfrageLabelsOhneRoute } from "../../src/utils/telemetrie.ts";

const BENUTZER = "123456";
const INSTANZ = "instanz-direkt";
const ANBIETER_AUFRUFE = "hermes.anbieter.aufrufe";
const ANBIETER_DAUER = "hermes.anbieter.dauer";
const ANBIETER_GRENZEN = [10, 50, 100, 250, 500, 1000, 2500, 10000];
const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60000;
const ABGABE_RUNDEN = 50;

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, benutzer: BENUTZER, token: TOKEN, instanzKennung: INSTANZ });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

const metriken = (exporte) =>
  exporte.flatMap((e) => e.resourceMetrics).flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const punkte = (exporte, name) =>
  metriken(exporte)
    .filter((m) => m.name === name)
    .flatMap((m) => (m.histogram ?? m.sum).dataPoints);
const labels = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));

async function abgeben() {
  for (let runde = 0; runde < ABGABE_RUNDEN; runde += 1) await new Promise((fertig) => setImmediate(fertig));
}

const metrikAngekommen = (t, empfaenger, name) =>
  warteBis(t, { quellen: [empfaenger.ereignisse] }, () => punkte(empfaenger.exporte, name).length > 0);

for (const [status, klasse] of [
  [0, "andere"],
  [99, "andere"],
  [100, "1xx"],
  [199, "1xx"],
  [200, "2xx"],
  [301, "3xx"],
  [400, "4xx"],
  [404, "4xx"],
  [428, "4xx"],
  [429, "429"],
  [430, "4xx"],
  [500, "5xx"],
  [503, "5xx"],
  [599, "5xx"],
  [600, "andere"],
]) {
  test(`Eine Antwort mit Status ${status} steht in den Messwerten unter ${klasse}`, () => {
    assert.equal(anfrageLabelsOhneRoute({ method: "GET", status }).status_class, klasse);
  });
}

for (const [methode, erwartet] of [
  ["GET", "GET"],
  ["HEAD", "HEAD"],
  ["POST", "POST"],
  ["PUT", "PUT"],
  ["PATCH", "PATCH"],
  ["DELETE", "DELETE"],
  ["OPTIONS", "OPTIONS"],
  ["TRACE", "andere"],
  ["get", "andere"],
  [undefined, "andere"],
]) {
  test(`Eine Anfrage mit der Methode ${methode} steht in den Messwerten unter ${erwartet}`, () => {
    assert.equal(anfrageLabelsOhneRoute({ method: methode, status: 200 }).method, erwartet);
  });
}

test("Telemetrie direkt: die Anbieter-Messung exportiert Zaehler und Dauer-Histogramm mit ihren Labels", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    anbieterMesser.messeAnbieter({ anbieter: "telnyx", vorgang: "sms", ergebnis: "ok", dauerMs: 75 });
    anbieterMesser.messeAnbieter({ anbieter: "telnyx", vorgang: "sms", ergebnis: "ok", dauerMs: 75 });
    await telemetrie.spuele();
    const [zaehler] = punkte(empfaenger.exporte, ANBIETER_AUFRUFE);
    assert.deepEqual(labels(zaehler), { anbieter: "telnyx", vorgang: "sms", ergebnis: "ok" });
    assert.equal(Number(zaehler.asInt ?? zaehler.asDouble), 2);
    const dauer = metriken(empfaenger.exporte).find((m) => m.name === ANBIETER_DAUER);
    assert.equal(dauer.unit, "ms");
    const [punkt] = dauer.histogram.dataPoints;
    assert.deepEqual(labels(punkt), { anbieter: "telnyx", vorgang: "sms" });
    assert.deepEqual(punkt.explicitBounds, ANBIETER_GRENZEN);
    assert.equal(punkt.sum, 150);
    assert.equal(Number(punkt.count), 2);
  });
});

test("Telemetrie direkt: nach stoppe() exportiert der Anbieter-Messer nichts mehr", async () => {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, benutzer: BENUTZER, token: TOKEN, instanzKennung: INSTANZ });
  anbieterMesser.messeAnbieter({ anbieter: "a", vorgang: "v", ergebnis: "vor", dauerMs: 1 });
  await telemetrie.stoppe();
  const davor = empfaenger.exporte.length;
  assert.ok(davor >= 1);
  assert.equal(anbieterMesser.messeAnbieter({ anbieter: "a", vorgang: "v", ergebnis: "nach", dauerMs: 1 }), undefined);
  assert.equal(empfaenger.exporte.length, davor);
  assert.equal(JSON.stringify(empfaenger.exporte).includes('"nach"'), false);
  await empfaenger.stop();
});

test("Telemetrie direkt: ohne Angabe exportiert die Messung nach einer Minute und nicht vorher", { timeout: ZEITGRENZE_MS }, async (t) => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
      telemetrie.messeAnbieter({ anbieter: "a", vorgang: "v", ergebnis: "ok", dauerMs: 1 });
      mock.timers.tick(MINUTE_MS - 1);
      await abgeben();
      assert.equal(empfaenger.exporte.length, 0);
      mock.timers.tick(1);
      await metrikAngekommen(t, empfaenger, ANBIETER_AUFRUFE);
      assert.equal(empfaenger.exporte.length, 1);
    });
  } finally {
    mock.timers.reset();
  }
});
