import { test } from "node:test";
import assert from "node:assert/strict";
import { makeFixedWindowCounter } from "../../src/utils/middleware.ts";

test("Limit-Grenze: N Treffer erlaubt, N+1-ter abgelehnt (retryAfterS > 0)", () => {
  const hit = makeFixedWindowCounter({ windowMs: 60_000, limit: 2, sweepMs: 300_000 });
  assert.equal(hit("k").allowed, true, "1. Treffer erlaubt");
  assert.equal(hit("k").allowed, true, "2. Treffer erlaubt (== Limit)");
  const third = hit("k");
  assert.equal(third.allowed, false, "3. Treffer (N+1) abgelehnt");
  assert.ok(third.retryAfterS > 0, "retryAfterS ist positiv");
});

test("Schluessel-Isolation: zwei Keys teilen sich das Fenster nicht", () => {
  const hit = makeFixedWindowCounter({ windowMs: 60_000, limit: 1, sweepMs: 300_000 });
  assert.equal(hit("a").allowed, true);
  assert.equal(hit("a").allowed, false, "a am Limit");
  assert.equal(hit("b").allowed, true, "b hat einen eigenen Zaehler");
});

test("Window-Reset: am Limit bleibt der Zaehler bis 59999 ms gesperrt und ist nach 60000 ms wieder frei", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const hit = makeFixedWindowCounter({ windowMs: 60_000, limit: 1, sweepMs: 300_000 });
  assert.equal(hit("k").allowed, true, "1. Treffer erlaubt");
  t.mock.timers.setTime(59_999);
  assert.equal(hit("k").allowed, false, "nach 59999 ms noch gesperrt");
  t.mock.timers.setTime(60_000);
  assert.equal(hit("k").allowed, true, "nach 60000 ms wieder erlaubt");
});

test("peek zaehlt nicht mit und sperrt erst, wenn das Fenster ausgeschoepft ist", () => {
  const hit = makeFixedWindowCounter({ windowMs: 60_000, limit: 2, sweepMs: 300_000 });
  assert.equal(hit.peek("k").allowed, true, "unbekannter Schluessel frei");
  assert.equal(hit.peek("k").allowed, true, "peek hat nicht gezaehlt");
  hit("k");
  assert.equal(hit.peek("k").allowed, true, "1 von 2 verbraucht - noch frei");
  hit("k");
  const voll = hit.peek("k");
  assert.equal(voll.allowed, false, "2 von 2 verbraucht - naechster hit waere abgelehnt");
  assert.ok(voll.retryAfterS > 0, "retryAfterS ist positiv");
  assert.equal(hit.peek("b").allowed, true, "anderer Schluessel unberuehrt");
});
