import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test, mock } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { warteBis } from "../pg-helpers.js";
import { messwerte, startEmpfaenger } from "./otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";

const EXPORT_INTERVALL_MS = 50;
const P99 = "hermes.eventloop.delay.p99";
const ZEITGRENZE_MS = 120_000;

test("Ressourcenmessung B4: liefert der Pool-Zustand nach dem Scharfschalten null, gibt es keine Warnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await startEmpfaenger();
  const warnungen = mock.method(console, "warn", () => {});
  let aufrufe = 0;
  const zaehler = new EventEmitter();
  const poolZustand = () => {
    aufrufe += 1;
    zaehler.emit("aenderung", "poolZustand");
    return aufrufe === 1 ? { offen: 1, wartend: 0 } : null;
  };
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN, intervallMs: EXPORT_INTERVALL_MS, poolZustand });
  try {
    await warteBis(t, { quellen: [empfaenger.ereignisse] }, () => empfaenger.exporte.map(messwerte).findLast((m) => m[P99] || m["hermes.db.pool.open"]));
    await warteBis(t, { quellen: [empfaenger.ereignisse, zaehler] }, () => empfaenger.exporte.length > 0 && aufrufe >= 3);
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
