import assert from "node:assert/strict";
import { test } from "node:test";

import { STARTER_AUFTRAG } from "../../src/kundenkonto/abo-auftrag-eingaben.ts";

for (const { fall, koerper, liftsCancellation } of [
  { fall: "ohne Körper: nein", koerper: undefined, liftsCancellation: false },
  { fall: "ohne Angabe: nein", koerper: {}, liftsCancellation: false },
  { fall: "false: nein", koerper: { liftsCancellation: false }, liftsCancellation: false },
  { fall: "true: ja", koerper: { liftsCancellation: true }, liftsCancellation: true },
]) {
  test(`Wechsel zu Starter, darf er eine Kündigung aufheben? ${fall}`, () => {
    assert.deepEqual(STARTER_AUFTRAG.parse(koerper), { liftsCancellation });
  });
}

for (const wert of ["ja", "true", 1, null]) {
  test(`Wechsel zu Starter: liftsCancellation ${JSON.stringify(wert)} ist ungültig, denn nur wahr oder falsch hebt eine Kündigung auf oder nicht`, () => {
    assert.equal(STARTER_AUFTRAG.safeParse({ liftsCancellation: wert }).success, false);
  });
}
