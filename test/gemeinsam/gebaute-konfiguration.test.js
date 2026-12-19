import { test } from "node:test";
import assert from "node:assert/strict";
import { gebauteKonfiguration } from "./gebaute-konfiguration.js";

const STRIPE_WIEDERHOLUNG = "billing.stripeCustomerRetryDelayMs";
const SYNTHESE_FRIST = "voice.elevenLabsPlayTts.synthTimeoutMs";
const STUNDENLIMIT = "safety.maxCallsPerHour";
const STRIPE_WIEDERHOLUNG_STANDARD_MS = 2000;
const STRIPE_WIEDERHOLUNG_GESETZT_MS = 7000;
const SYNTHESE_FRIST_STANDARD = 2000;
const STUNDENLIMIT_TESTBASIS = 100;
const STUNDENLIMIT_STANDARD = 6;

test("ohne gesetzte Variable liefert die gebaute Konfiguration den Standardwert, auch verschachtelt", () => {
  assert.deepEqual(gebauteKonfiguration({}, [STRIPE_WIEDERHOLUNG, SYNTHESE_FRIST]), {
    [STRIPE_WIEDERHOLUNG]: STRIPE_WIEDERHOLUNG_STANDARD_MS,
    [SYNTHESE_FRIST]: SYNTHESE_FRIST_STANDARD,
  });
});

test("eine gesetzte Variable landet im gebauten Feld", () => {
  const gebaut = gebauteKonfiguration({ STRIPE_CUSTOMER_RETRY_DELAY_MS: String(STRIPE_WIEDERHOLUNG_GESETZT_MS) }, [STRIPE_WIEDERHOLUNG]);
  assert.deepEqual(gebaut, { [STRIPE_WIEDERHOLUNG]: STRIPE_WIEDERHOLUNG_GESETZT_MS });
});

test("undefined entfernt eine Variable aus der Testbasis, sodass der Standardwert greift", () => {
  assert.deepEqual(gebauteKonfiguration({}, [STUNDENLIMIT]), { [STUNDENLIMIT]: STUNDENLIMIT_TESTBASIS });
  const gebaut = gebauteKonfiguration({ MAX_CALLS_PER_HOUR: undefined }, [STUNDENLIMIT]);
  assert.deepEqual(gebaut, { [STUNDENLIMIT]: STUNDENLIMIT_STANDARD });
});

test("ein verlangtes Feld ohne Wert in der gebauten Konfiguration bricht ab, statt still zu fehlen", () => {
  const OHNE_WERT = `${STUNDENLIMIT}.gibtEsNicht`;
  assert.throws(() => gebauteKonfiguration({}, [OHNE_WERT, STUNDENLIMIT]), (fehler) => fehler.message.includes(OHNE_WERT));
});

test("ein übergebenes NODE_ENV außer test bricht ab, statt still verworfen zu werden", () => {
  for (const nodeEnv of ["production", undefined]) {
    assert.throws(
      () => gebauteKonfiguration({ NODE_ENV: nodeEnv }, [STUNDENLIMIT]),
      (fehler) => fehler.message.includes("NODE_ENV") && fehler.message.includes(String(nodeEnv)),
    );
  }
});

test("ein übergebenes NODE_ENV=test ändert nichts an der gebauten Konfiguration", () => {
  assert.deepEqual(gebauteKonfiguration({ NODE_ENV: "test" }, [STUNDENLIMIT]), { [STUNDENLIMIT]: STUNDENLIMIT_TESTBASIS });
});
