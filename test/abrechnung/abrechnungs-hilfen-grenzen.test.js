import assert from "node:assert/strict";
import { test } from "node:test";

import { declineDetail, declineOf } from "../../src/billing/decline.ts";
import { PROVISION_REASON, provisionAuditDetail } from "../../src/billing/provision-outcome.ts";

test("provisionAuditDetail: Tabelle aus Ergebnis und Audit-Zeile", () => {
  const faelle = [
    [null, "provision=none"],
    [undefined, "provision=none"],
    [{}, "provision=none"],
    [{ ok: true, wert: { reason: PROVISION_REASON.QUEUED } }, "provision=queued"],
    [{ ok: false, fehler: PROVISION_REASON.ALREADY_PROVISIONED }, "provision=already_provisioned"],
    [{ ok: false, fehler: PROVISION_REASON.PERSIST_ERROR }, "provision=withheld:persist_error"],
  ];
  for (const [ergebnis, erwartet] of faelle) assert.equal(provisionAuditDetail(ergebnis), erwartet);
});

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
