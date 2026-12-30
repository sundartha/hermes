import assert from "node:assert/strict";
import { test } from "node:test";

import { naechsterVersuchInMs } from "../../src/anrufe/leitung-auflegen.ts";

for (const { erneutMs, versuche, wartenMs } of [
  { erneutMs: 10_000, versuche: 1, wartenMs: 10_000 },
  { erneutMs: 10_000, versuche: 2, wartenMs: 20_000 },
  { erneutMs: 10_000, versuche: 3, wartenMs: 40_000 },
  { erneutMs: 10_000, versuche: 4, wartenMs: 60_000 },
  { erneutMs: 10_000, versuche: 5, wartenMs: 60_000 },
  { erneutMs: 10_000, versuche: 5000, wartenMs: 60_000 },
  { erneutMs: 2000, versuche: 5, wartenMs: 32_000 },
]) {
  test(`Bestätigt Telnyx das Auflegen nach Versuch ${versuche} nicht, folgt bei ${erneutMs} ms Grundabstand der nächste Befehl frühestens nach ${wartenMs} ms`, () => {
    assert.equal(naechsterVersuchInMs({ erneutMs, versuche }), wartenMs);
  });
}
