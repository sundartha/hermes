import assert from "node:assert/strict";
import { test } from "node:test";

import { makeGracefulShutdown } from "../../src/abschalten.js";

const GESAMTFRIST_MS = 10_000;
const TEILFRIST_MS = 8000;

function abschaltung(stopQueue) {
  const ablauf = [];
  const gracefulShutdown = makeGracefulShutdown({
    httpServer: { close: () => {}, closeIdleConnections() {} },
    store: { schreibvorgaengeAbwarten: (bis) => bis.then(() => ablauf.push("geschrieben")) },
    config: { server: { shutdownDrainTimeoutMs: GESAMTFRIST_MS } },
    stopQueue,
    exit: (code) => ablauf.push(`exit ${String(code)}`),
    log: () => {},
    logError: () => {},
  });
  return { ablauf, gracefulShutdown };
}

const anstehendeSchritte = () => new Promise((weiter) => setImmediate(weiter));

function beendeUhr(t) {
  t.mock.timers.tick(GESAMTFRIST_MS);
  t.mock.timers.reset();
}

test("Endet der Stopp der Warteschlange nach 7999 ms, wartet Hermes bis dahin auf ihn und beendet sich dann sofort mit Exit 0", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stopp = Promise.withResolvers();
  const lauf = abschaltung(() => stopp.promise);
  lauf.gracefulShutdown("SIGTERM");

  t.mock.timers.tick(TEILFRIST_MS - 1);
  await anstehendeSchritte();
  assert.deepEqual(lauf.ablauf, [], "bei 7999 ms läuft der Stopp der Warteschlange noch, Hermes darf sich noch nicht beenden");

  stopp.resolve(true);
  await anstehendeSchritte();
  assert.deepEqual(lauf.ablauf, ["geschrieben", "exit 0"], "nach dem Stopp beendet sich Hermes, ohne dass weitere Zeit vergeht");
  beendeUhr(t);
});

test("Hängt der Stopp der Warteschlange, wartet Hermes 8 der 10 Sekunden auf ihn, dann nur noch auf die Schreibvorgänge und endet mit Exit 0", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lauf = abschaltung(() => new Promise(() => {}));
  lauf.gracefulShutdown("SIGTERM");

  t.mock.timers.tick(TEILFRIST_MS - 1);
  await anstehendeSchritte();
  assert.deepEqual(lauf.ablauf, [], "bei 7999 ms wartet Hermes noch auf die Warteschlange");

  t.mock.timers.tick(1);
  await anstehendeSchritte();
  assert.deepEqual(lauf.ablauf, ["geschrieben", "exit 0"], "bei 8000 ms wartet Hermes nicht weiter, schreibt fertig und endet vor der Gesamtfrist");
  beendeUhr(t);
});

test("Scheitert der Stopp der Warteschlange, wartet Hermes trotzdem die Schreibvorgaenge ab und endet mit Exit 0", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lauf = abschaltung(() => Promise.reject(new Error("Verbindung weg")));

  await lauf.gracefulShutdown("SIGTERM");

  assert.deepEqual(lauf.ablauf, ["geschrieben", "exit 0"]);
  beendeUhr(t);
});
