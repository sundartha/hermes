import assert from "node:assert/strict";
import { test } from "node:test";

import { makeGracefulShutdown, zaehleAbschluesse } from "../../src/abschalten.js";

test("endet der laufende Abschluss vor der Teilfrist: keine Teilfrist-Zeile, letztes Schreiben und exit(0)", async () => {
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
    config: { server: { shutdownDrainTimeoutMs: 10000 } },
    abschluesse,
    exit: (code) => ereignisse.push(`exit${code}`),
    log: (zeile) => logs.push(zeile),
    logError: () => {},
  });
  let fertigstellen;
  const gate = new Promise((resolve) => (fertigstellen = resolve));
  const laufend = abschluesse.umhuelle(() => gate)({ id: "c1" });
  const fertig = stoppen("SIGTERM");
  await new Promise((resolve) => setImmediate(resolve));
  fertigstellen();
  await laufend;
  await fertig;
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(!logs.some((zeile) => zeile.includes("Abschlüsse")), logs.join("\n"));
});
