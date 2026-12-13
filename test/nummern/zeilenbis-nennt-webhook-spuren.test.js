import assert from "node:assert/strict";
import test from "node:test";

import { laufendeAusgaben } from "../gemeinsam/instanz-ausgabe.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;

test("startServer führt die Ausgabe des Prozesses, solange er läuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const server = await starteHermesAufPglite();
  const marke = `laeuft auf http://localhost:${server.port}`;
  const fuehrt = () => [...laufendeAusgaben].some((ausgabe) => ausgabe.text.includes(marke));
  try {
    await server.warteBis(t, () => /laeuft auf/.test(server.stdout));
    assert.equal(fuehrt(), true);
  } finally {
    await server.stop();
  }
  assert.equal(fuehrt(), false);
});
