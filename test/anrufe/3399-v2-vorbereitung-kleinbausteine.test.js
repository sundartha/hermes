import assert from "node:assert/strict";
import { test } from "node:test";

import { isSttProfile } from "../../src/begriffe/stt-profile.ts";

test("3399-v2: Sprachprofil erkennt nur ihre bekannten Werte", () => {
  const tabelle = [
    [isSttProfile, "accurate", true],
    [isSttProfile, "fast", false],
    [isSttProfile, undefined, false],
  ];
  for (const [pruefe, wert, erwartet] of tabelle) assert.equal(pruefe(wert), erwartet, `${wert}`);
});
