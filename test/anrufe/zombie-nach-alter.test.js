import assert from "node:assert/strict";
import { test } from "node:test";
import { isoVor } from "../_iel-inbound-harness.js";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const DOMESTIC_TO = "+4915112345678";
const MAX_S = 60;
const SEKUNDEN_JE_MINUTE = 60;
const FRISTEN_TAKT_MS = "40";
const ZEITGRENZE_MS = 120_000;

function abgelaufenVorMinuten(id, minuten) {
  const answeredAt = isoVor(MAX_S + minuten * SEKUNDEN_JE_MINUTE);
  return seedCall({
    id, direction: "outbound", to: DOMESTIC_TO, status: "active",
    answeredAt, startedAt: answeredAt, endedAt: null, maxDurationS: MAX_S,
  });
}

test("Ein frisch gestarteter Prozess beendet einen vor 1 Minute abgelaufenen Anruf als completed, einen vor 11 Minuten abgelaufenen als failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { FRISTEN_TAKT_MS },
    seed: seedState({ calls: [abgelaufenVorMinuten("jung", 1), abgelaufenVorMinuten("alt", 11)] }),
  });
  try {
    const stand = await srv.warteBis(t, async () => {
      const st = await srv.leseSpeicher();
      return st.calls.find((c) => c.id === "jung")?.billedAt && st.calls.find((c) => c.id === "alt")?.billedAt && st;
    });
    assert.equal(stand.calls.find((c) => c.id === "jung").status, "completed");
    assert.equal(stand.calls.find((c) => c.id === "alt").status, "failed");
  } finally {
    await srv.stop();
  }
});

test("Ein vor 9 Minuten abgelaufener Anruf endet completed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { FRISTEN_TAKT_MS },
    seed: seedState({ calls: [abgelaufenVorMinuten("neun", 9)] }),
  });
  try {
    const stand = await srv.warteBis(t, async () => {
      const st = await srv.leseSpeicher();
      return st.calls.find((c) => c.id === "neun")?.billedAt && st;
    });
    assert.equal(stand.calls.find((c) => c.id === "neun").status, "completed");
  } finally {
    await srv.stop();
  }
});
