import assert from "node:assert/strict";
import { test } from "node:test";

import { makeOutboundGates } from "../../src/telephony/outbound-gates.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const TENANT = "T";

function baue(audit) {
  const { gates } = makeOutboundGates({
    store: {
      withStoreLock: (fn) => fn(),
      tryReserveOutboundBudget: () => true,
      reserveExceedsBudget: () => false,
      tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 0, remainingCents: 1000 }),
      claimPlatformSpendWarning: () => ({ totalCents: 1005, monthKey: "2026-07" }),
    },
    config: withConfigNamespaces({ platformAlertSmsTo: "" }),
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    audit,
    messaging: () => ({ sendSms: () => Promise.resolve() }),
  });
  return gates.find((gate) => gate.name === "reserve_budget");
}

async function lauf(t, geworfen) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.map(String).join(" ")));
  const gate = baue(() => {
    throw geworfen;
  });
  const ergebnis = await gate.run({
    to: "+491711234567",
    tenantId: TENANT,
    requestedBy: "owner",
    reserveCents: 60,
    fromNumber: "+491700000000",
    outboundProvider: "telnyx",
  });
  return { ergebnis, zeilen };
}

test("Ausgabenwarnung: Fehler ohne Error-Typ steht mit Text im Betreiber-Log, der Anruf bleibt erlaubt", async (t) => {
  const { ergebnis, zeilen } = await lauf(t, "kaputt-als-text");
  assert.equal(ergebnis, null);
  assert.deepEqual(zeilen, ["[platform_spend_warning] kaputt-als-text"]);
});

test("Ausgabenwarnung: Error meldet seine Nachricht im Betreiber-Log", async (t) => {
  const { zeilen } = await lauf(t, new Error("audit-boom"));
  assert.deepEqual(zeilen, ["[platform_spend_warning] audit-boom"]);
});
