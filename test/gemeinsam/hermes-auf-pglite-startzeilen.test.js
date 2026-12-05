import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPglite } from "../pg-helpers.js";

const FINGERABDRUCK = /\[boot\] configHash=[a-f0-9]{64}/;

test("Hermes auf pglite: nach dem Start stehen Startzeile mit dem Port und der Konfig-Fingerabdruck schon in der Ausgabe", async () => {
  const hermes = await starteHermesAufPglite();
  try {
    assert.ok(
      hermes.stdout.includes(`Hermes Gateway laeuft auf http://localhost:${hermes.port}`),
      `Startzeile fehlt:\n${hermes.stdout}`,
    );
    assert.match(hermes.stdout, FINGERABDRUCK);
  } finally {
    await hermes.stop();
  }
});
