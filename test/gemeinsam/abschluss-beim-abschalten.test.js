import assert from "node:assert/strict";
import { test } from "node:test";

import { makeGracefulShutdown, zaehleAbschluesse } from "../../src/abschalten.js";

const CONFIG = { server: { shutdownDrainTimeoutMs: 10000 } };
const TEILFRIST_MS = 8000;
const GESAMTFRIST_MS = 10000;

function aufbau() {
  const abschluesse = zaehleAbschluesse();
  const ereignisse = [];
  const logs = [];
  const stoppen = makeGracefulShutdown({
    httpServer: { close: () => {}, closeIdleConnections() {} },
    store: {
      schreibvorgaengeAbwarten: async (bis) => {
        await bis;
        ereignisse.push("geschrieben");
      },
    },
    config: CONFIG,
    abschluesse,
    exit: (code) => ereignisse.push(`exit${code}`),
    log: (zeile) => logs.push(zeile),
    logError: () => {},
  });
  return { abschluesse, ereignisse, logs, stoppen };
}

function offenerAbschluss(ereignisse) {
  let fertigstellen;
  const summary = new Promise((resolve) => (fertigstellen = resolve));
  const finishCall = async () => {
    await summary;
    ereignisse.push("benachrichtigung", "sms", "mail");
  };
  return { finishCall, fertigstellen };
}

async function einTakt() {
  await new Promise((resolve) => setImmediate(resolve));
}

for (const herkunft of ["ausgehend (Abfrage-Takt)", "eingehend (HTTP-Anfrage)"]) {
  test(`${herkunft}: exit(0) erst nach Benachrichtigung, SMS und Mail des laufenden Abschlusses, ohne Meldung zur Teilfrist`, async () => {
    const { abschluesse, ereignisse, logs, stoppen } = aufbau();
    const { finishCall, fertigstellen } = offenerAbschluss(ereignisse);
    const laufend = abschluesse.umhuelle(finishCall)({ id: "c1" });
    const fertig = stoppen("SIGTERM");
    await einTakt();
    assert.deepEqual(ereignisse, [], "Abschluss offen: noch nicht fertig geschrieben, kein Exit");
    fertigstellen();
    await laufend;
    await fertig;
    assert.deepEqual(ereignisse, ["benachrichtigung", "sms", "mail", "geschrieben", "exit0"]);
    assert.ok(!logs.some((zeile) => zeile.includes("Teilfrist")), logs.join("\n"));
  });
}

test("ueberschreitet der Abschluss die Teilfrist: das letzte Schreiben folgt, Zeile erscheint, Gesamtfrist und exit(1) bleiben", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { abschluesse, ereignisse, logs, stoppen } = aufbau();
  const { finishCall } = offenerAbschluss(ereignisse);
  void abschluesse.umhuelle(finishCall)({ id: "c1" });
  const fertig = stoppen("SIGTERM");
  t.mock.timers.tick(TEILFRIST_MS - 1);
  await einTakt();
  assert.deepEqual(ereignisse, [], "vor der Teilfrist wird weiter gewartet");
  t.mock.timers.tick(1);
  await fertig;
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(
    logs.includes("[shutdown] Teilfrist abgelaufen - 1 laufende Abschlüsse nicht abgewartet"),
    logs.join("\n"),
  );
  t.mock.timers.tick(GESAMTFRIST_MS - TEILFRIST_MS);
  assert.deepEqual(ereignisse, ["geschrieben", "exit0", "exit1"]);
});

test("ohne laufenden Abschluss: Ablauf unveraendert, keine Teilfrist-Zeile", async () => {
  const { ereignisse, logs, stoppen } = aufbau();
  await stoppen("SIGTERM");
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(!logs.some((zeile) => zeile.includes("Abschlüsse")));
});

test("ein fertiger Abschluss zaehlt nicht mehr als laufend", async () => {
  const { abschluesse, ereignisse, logs, stoppen } = aufbau();
  await abschluesse.umhuelle(async () => {})({ id: "c1" });
  await stoppen("SIGTERM");
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(!logs.some((zeile) => zeile.includes("Abschlüsse")));
});

test("endet der Abschluss mit Fehler: Fehler erreicht den Aufrufer, das Abschalten laeuft durch", async () => {
  const { abschluesse, ereignisse, stoppen } = aufbau();
  let scheitern;
  const gate = new Promise((_, reject) => (scheitern = reject));
  const laufend = abschluesse.umhuelle(() => gate)({ id: "c1" });
  const fehlerAmAufrufer = assert.rejects(laufend, /Zusammenfassung kaputt/);
  const fertig = stoppen("SIGTERM");
  await einTakt();
  scheitern(new Error("Zusammenfassung kaputt"));
  await fehlerAmAufrufer;
  await fertig;
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
});

test("umhuelle reicht Argumente und Ergebnis unveraendert durch", async () => {
  const { abschluesse } = aufbau();
  const ergebnis = await abschluesse.umhuelle(async (a, b) => ({ a, b }))("x", 2);
  assert.deepEqual(ergebnis, { a: "x", b: 2 });
});
