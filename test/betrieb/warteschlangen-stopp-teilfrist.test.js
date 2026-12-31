import assert from "node:assert/strict";
import { test } from "node:test";

import { makeGracefulShutdown } from "../../src/abschalten.js";

const GESAMTFRIST_MS = 10_000;
const TEILFRIST_MS = 8000;
const GESTOPPT = "[shutdown] Warteschlange gestoppt";
const NICHT_RECHTZEITIG = "[shutdown] Warteschlange nicht rechtzeitig gestoppt - weiter mit den Schreibvorgängen";
const GESCHRIEBEN = "[shutdown] Alle Schreibvorgänge abgeschlossen";

function abschaltung(stopQueue) {
  const ablauf = [];
  const gracefulShutdown = makeGracefulShutdown({
    httpServer: { close: () => {}, closeIdleConnections() {} },
    store: { schreibvorgaengeAbwarten: (bis) => bis.then(() => ablauf.push("geschrieben")) },
    config: { server: { shutdownDrainTimeoutMs: GESAMTFRIST_MS } },
    stopQueue,
    exit: (code) => ablauf.push(`exit ${String(code)}`),
    log: (zeile) => ablauf.push(zeile),
    logError: (zeile) => ablauf.push(zeile),
  });
  const warteschlangenZeilen = () => ablauf.filter((zeile) => zeile.startsWith("[shutdown] Warteschlange"));
  return { ablauf, warteschlangenZeilen, gracefulShutdown };
}

function beendeUhr(t) {
  t.mock.timers.tick(GESAMTFRIST_MS);
  t.mock.timers.reset();
}

test("warteschlangen-stopp-teilfrist: endet der Stopp der Warteschlange 1 ms vor der Teilfrist von 80 % der Gesamtfrist, gilt sie als gestoppt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stopp = Promise.withResolvers();
  const lauf = abschaltung(() => stopp.promise);
  const abgeschaltet = lauf.gracefulShutdown("SIGTERM");

  t.mock.timers.tick(TEILFRIST_MS - 1);
  stopp.resolve(true);
  await abgeschaltet;

  assert.deepEqual(lauf.warteschlangenZeilen(), [GESTOPPT], "vor Ablauf der Teilfrist (TEILFRIST_ANTEIL 0.8 in src/abschalten.js) zaehlt der gelungene Stopp");
  assert.deepEqual(lauf.ablauf.slice(-3), ["geschrieben", GESCHRIEBEN, "exit 0"]);
  beendeUhr(t);
});

test("warteschlangen-stopp-teilfrist: haengt der Stopp der Warteschlange, laeuft das Abschalten genau nach der Teilfrist von 80 % der Gesamtfrist mit den Schreibvorgängen weiter und endet mit Exit 0", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lauf = abschaltung(() => new Promise(() => {}));
  const abgeschaltet = lauf.gracefulShutdown("SIGTERM");

  t.mock.timers.tick(TEILFRIST_MS);
  await abgeschaltet;

  assert.deepEqual(
    lauf.warteschlangenZeilen(),
    [NICHT_RECHTZEITIG],
    "nach der Teilfrist (TEILFRIST_ANTEIL 0.8 in src/abschalten.js) wartet das Abschalten nicht weiter auf den haengenden Stopp",
  );
  assert.deepEqual(lauf.ablauf.slice(-3), ["geschrieben", GESCHRIEBEN, "exit 0"], "die Schreibvorgänge folgen dem abgebrochenen Warten, die Gesamtfrist ist nicht abgelaufen");
  beendeUhr(t);
});

test("Scheitert der Stopp der Warteschlange, wartet Hermes trotzdem die Schreibvorgaenge ab und endet mit Exit 0", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lauf = abschaltung(() => Promise.reject(new Error("Verbindung weg")));

  await lauf.gracefulShutdown("SIGTERM");

  assert.deepEqual(lauf.ablauf.filter((schritt) => !schritt.startsWith("[")), ["geschrieben", "exit 0"]);
  beendeUhr(t);
});
