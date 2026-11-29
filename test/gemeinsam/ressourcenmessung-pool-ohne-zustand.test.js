import assert from "node:assert/strict";
import { test, mock } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { startEmpfaenger, warteAufExport } from "./otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";

const EXPORT_INTERVALL_MS = 50;
const P99 = "hermes.eventloop.delay.p99";

test("Ressourcenmessung B4: liefert der Pool-Zustand nach dem Scharfschalten null, gibt es keine Warnung", async () => {
  const empfaenger = await startEmpfaenger();
  const warnungen = mock.method(console, "warn", () => {});
  let aufrufe = 0;
  const poolZustand = () => {
    aufrufe += 1;
    return aufrufe === 1 ? { offen: 1, wartend: 0 } : null;
  };
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN, intervallMs: EXPORT_INTERVALL_MS, poolZustand });
  try {
    await warteAufExport(empfaenger, (m) => m[P99] || m["hermes.db.pool.open"]);
    await warteAufExport(empfaenger, () => aufrufe >= 3);
    assert.ok(aufrufe >= 2);
    assert.deepEqual(
      warnungen.mock.calls.map((a) => a.arguments[0]),
      [],
    );
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
    warnungen.mock.restore();
  }
});
