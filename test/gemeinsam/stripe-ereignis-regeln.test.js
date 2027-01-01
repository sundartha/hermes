import assert from "node:assert/strict";
import { test } from "node:test";

import { wartenBisFrei } from "../../src/billing/stripe-ereignis-regeln.ts";
import { jumpClock } from "../fake-clock.js";

const HOECHSTENS_VERSUCHE = 300;

function gesperrtesEreignis({ freiNachMs }) {
  const uhr = jumpClock(0);
  let versuche = 0;
  const versuch = async () => {
    versuche += 1;
    assert.ok(versuche <= HOECHSTENS_VERSUCHE, `wartet nach ${uhr.elapsedMs()} ms immer noch auf die Sperre, erwartet war Aufgeben nach 10000 ms`);
    return uhr.elapsedMs() >= freiNachMs ? { id: "evt_1" } : null;
  };
  return { uhr, warten: () => wartenBisFrei({ versuch, jetzt: uhr.now, schlafen: uhr.sleep }) };
}

test("Ein gesperrtes Stripe-Ereignis, das nach 9900 ms frei wird, wird noch verarbeitet", async () => {
  const { warten } = gesperrtesEreignis({ freiNachMs: 9900 });
  assert.deepEqual(await warten(), { id: "evt_1" });
});

test("Ein Stripe-Ereignis, das gesperrt bleibt, scheitert nach 10000 ms, damit Stripe es erneut zustellt", async () => {
  const { uhr, warten } = gesperrtesEreignis({ freiNachMs: Infinity });
  await assert.rejects(warten(), { message: "stripe event lock busy" });
  assert.equal(uhr.elapsedMs(), 10_000);
});
