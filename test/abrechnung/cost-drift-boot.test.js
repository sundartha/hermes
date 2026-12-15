import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { COST_TRUING_SOURCE } from "../../src/begriffe/abrechnung.ts";
import { seedCall, seedState } from "../helpers.js";

test("P5-B3: BASE_ENV (leerer Alarmkanal) -> Server startet, genau eine PLATFORM_ALERT_SMS_TO-WARN, kein Boot-Refusal", async () => {
  const srv = await starteHermesAufPglite({});
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    const matches = srv.stdout.match(/PLATFORM_ALERT_SMS_TO ist leer/g);
    assert.equal(matches ? matches.length : 0, 1, `erwartet genau eine WARN-Zeile, Output:\n${srv.stdout}`);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
  } finally {
    await srv.stop();
  }
});

test("P5-B4: PLATFORM_ALERT_SMS_TO gesetzt -> keine Alarmkanal-WARN, die Nummer erscheint NIRGENDS im Log", async () => {
  const NUMBER = "+491234567890";
  const srv = await starteHermesAufPglite({ env: { PLATFORM_ALERT_SMS_TO: NUMBER } });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(srv.stdout, /PLATFORM_ALERT_SMS_TO ist leer/);
    assert.doesNotMatch(
      srv.stdout,
      new RegExp(NUMBER.replace("+", "\\+")),
      "die Zielnummer darf nirgends im Boot-Log erscheinen (Regel 4/PII)",
    );
  } finally {
    await srv.stop();
  }
});

test("P5-B5: genau eine [boot] Tarif-Drift:-Zeile, nicht eine je Praefix (WARN-Muedigkeit)", async () => {
  const srv = await starteHermesAufPglite({});
  try {
    const matches = srv.stdout.match(/\[boot\] Tarif-Drift:/g);
    assert.equal(matches ? matches.length : 0, 1, `erwartet genau eine Zeile, Output:\n${srv.stdout}`);
  } finally {
    await srv.stop();
  }
});

const MINUTE_MS = 60_000;
const MICRO_CENTS_PER_CENT = 1_000_000;
const PROBE_KOSTEN_CENT = 5;

test("Kriterium 4: Anruf nur in der Datenbank (andere Instanz) zaehlt in der Tarif-Drift-Zeile beim Start", async () => {
  const jetzt = Date.now();
  const seed = seedState({
    calls: [
      seedCall({
        id: "call_drift_probe",
        from: "+4930123456",
        to: "+4915112345678",
        status: "completed",
        answeredAt: new Date(jetzt - 2 * MINUTE_MS).toISOString(),
        endedAt: new Date(jetzt - MINUTE_MS).toISOString(),
        actualCostMicroCents: PROBE_KOSTEN_CENT * MICRO_CENTS_PER_CENT,
        costTruedSource: COST_TRUING_SOURCE.DETAIL_RECORDS,
      }),
    ],
  });
  const srv = await starteHermesAufPglite({ seed });
  try {
    assert.match(srv.stdout, /\[boot\] Tarif-Drift: praefix=\+49 stichproben=1 /);
    assert.match(srv.stdout, /praefix=\+33 stichproben=0 /);
  } finally {
    await srv.stop();
  }
});
