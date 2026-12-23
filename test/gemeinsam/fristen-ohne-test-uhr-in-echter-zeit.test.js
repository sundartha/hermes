import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { fristSignal, loescheTakt, stelleTakt, stelleWecker } from "../../src/utils/zeitquelle.ts";

const FRIST_MS = 20;
const ZEITGRENZE_MS = 5000;


async function abbruchAbwarten(signal) {
  const takt = stelleTakt(() => {}, 1000);
  try {
    if (!signal.aborted) await once(signal, "abort");
  } finally {
    loescheTakt(takt);
  }
}

test("fristen-ohne-test-uhr-in-echter-zeit: ohne angehaltene Test-Uhr laeuft ein Wecker nach echter Zeit ab, wie im Betrieb", { timeout: ZEITGRENZE_MS }, async () => {
  await new Promise((abgelaufen) => stelleWecker(abgelaufen, FRIST_MS));
});

test("fristen-ohne-test-uhr-in-echter-zeit: ohne angehaltene Test-Uhr bricht eine Frist aus fristSignal nach echter Zeit mit TimeoutError ab, wie im Betrieb", { timeout: ZEITGRENZE_MS }, async () => {
  const signal = fristSignal(FRIST_MS);
  await abbruchAbwarten(signal);
  assert.equal(signal.reason?.name, "TimeoutError");
});
