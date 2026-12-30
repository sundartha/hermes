import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { exporteAbJetzt, startEmpfaenger } from "./otlp-empfaenger.js";

const AUFRUF_UM = Date.parse("2026-03-02T10:00:00.000Z");

const meldung = (name, messung) => ({ name, resourceMetrics: [{ scopeMetrics: [{ metrics: [messung] }] }] });
const erfasst = (name, timeUnixNano) => meldung(name, { name: "hermes.beispiel", sum: { dataPoints: [{ timeUnixNano, asInt: "1" }] } });

const EINE_MS_VORHER = erfasst("1 ms vor dem Aufruf erfasst", "1772445599999000000");
const GLEICHZEITIG = erfasst("in derselben Millisekunde erfasst", "1772445600000000000");
const EINE_MS_DANACH = erfasst("1 ms nach dem Aufruf erfasst", "1772445600001000000");
const ZWEI_MS_DANACH = erfasst("2 ms nach dem Aufruf erfasst", "1772445600002000000");
const OHNE_MESSPUNKTE = meldung("ohne Messpunkte", { name: "hermes.beispiel", sum: { dataPoints: [] } });

const FAELLE = [
  { fall: "1 ms vor dem Aufruf erfasst: gehört nicht dazu", eingetroffen: [EINE_MS_VORHER], erwartet: [] },
  { fall: "in derselben Millisekunde erfasst: gehört nicht dazu", eingetroffen: [GLEICHZEITIG], erwartet: [] },
  { fall: "1 ms nach dem Aufruf erfasst: gehört dazu", eingetroffen: [EINE_MS_DANACH], erwartet: ["1 ms nach dem Aufruf erfasst"] },
  { fall: "ohne Messpunkte: gehört nicht dazu", eingetroffen: [OHNE_MESSPUNKTE], erwartet: [] },
  {
    fall: "eine alte Meldung trifft nach zwei neuen ein: nur die neuen gehören dazu",
    eingetroffen: [EINE_MS_DANACH, ZWEI_MS_DANACH, EINE_MS_VORHER],
    erwartet: ["1 ms nach dem Aufruf erfasst", "2 ms nach dem Aufruf erfasst"],
  },
];

for (const { fall, eingetroffen, erwartet } of FAELLE) {
  test(`Meldungen mit Messwerten ab jetzt, ${fall}`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: AUFRUF_UM });
    const empfaenger = { exporte: [] };
    const danachErfasste = exporteAbJetzt(empfaenger);
    empfaenger.exporte.push(...eingetroffen);

    assert.deepEqual(danachErfasste().map(({ name }) => name), erwartet);
  });
}

test("Wird der Empfänger für Messwerte beendet, wartet er nicht auf eine Meldung, die noch unterwegs ist", { timeout: 10_000 }, async (t) => {
  const empfaenger = await startEmpfaenger();
  const halbGesendet = http.request(empfaenger.url, { method: "POST", agent: false, headers: { expect: "100-continue" } });
  t.after(() => halbGesendet.destroy());
  halbGesendet.on("error", () => {});
  halbGesendet.flushHeaders();
  await once(halbGesendet, "continue", { signal: t.signal });

  const beendet = empfaenger.stop();
  halbGesendet.end(JSON.stringify(EINE_MS_DANACH));
  await beendet;

  assert.deepEqual(empfaenger.exporte, [], "der Empfänger hat vor seinem Ende noch auf die Meldung gewartet");
});
