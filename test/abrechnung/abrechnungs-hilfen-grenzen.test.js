import assert from "node:assert/strict";
import { test } from "node:test";

import { declineDetail, declineOf } from "../../src/billing/decline.ts";

test("declineOf: fehlender Fehlerkoerper ergibt lauter null, nicht einen Wurf", () => {
  const leer = { code: null, declineCode: null, type: null };
  assert.deepEqual(declineOf(null), leer);
  assert.deepEqual(declineOf(undefined), leer);
  assert.deepEqual(declineOf({}), leer);
});

test("declineDetail: gesetzte Felder stehen mit Leerzeichen getrennt in einer Zeile", () => {
  const decline = declineOf({ error: { code: "card_declined", decline_code: "insufficient_funds" } });
  assert.equal(declineDetail(decline), "code=card_declined decline_code=insufficient_funds");
});
