import { test } from "node:test";
import assert from "node:assert/strict";
import { makeOutboundGates } from "../../src/anrufe/eingang.ts";
import { maskNumber } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const VALID_TO = "+491711234567";
const TENANT = "T";

function baseCtx(overrides = {}) {
  return {
    to: VALID_TO,
    tenantId: TENANT,
    requestedBy: "owner",
    fromNumber: "+491700000000",
    outboundProvider: "telnyx",
    ...overrides,
  };
}

function makeGateDeps(o = {}) {
  return {
    store: {
      withStoreLock: (fn) => fn(),
      ...o.store,
    },
    config: withConfigNamespaces({ platformAlertSmsTo: "", ...o.config }),
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    audit: o.audit ?? (() => {}),
    messaging: o.messaging ?? (() => ({ sendSms: () => Promise.resolve() })),
  };
}

test("T19: erreicht der Kunde das Stundenlimit, nennt der Audit-Zusatz den Anfragenden", async () => {
  const deps = makeGateDeps({
    config: { maxCallsPerHour: 3 },
  });
  const { callQuotaDenial } = makeOutboundGates(deps);
  const ergebnis = await callQuotaDenial(baseCtx({ profile: { maxCallsPerHour: 1 } }), { zaehleAusgehend: async () => 5 });
  assert.equal(ergebnis.status, 429);
  assert.equal(ergebnis.audit.grund, "stundenlimit");
  assert.equal(ergebnis.audit.detail, `to=${maskNumber(VALID_TO)} grund=stundenlimit requestedBy=owner`);
});

test("T20: ist der Kunde bei den Leitungsplaetzen voll, nennt der Audit-Zusatz Mandant und Anfragenden", async () => {
  const { leitungsplatzAblehnung } = await import("../../src/anrufe/eingang.ts");
  const { LEITUNGSPLATZ_ENTSCHEIDUNG } = await import("../../src/store/eingang.js");
  const ergebnis = leitungsplatzAblehnung({ ctx: baseCtx(), entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL });
  assert.equal(ergebnis.status, 429);
  assert.equal(ergebnis.audit.detail, `to=${maskNumber(VALID_TO)} grund=gleichzeitig_limit tenant=${TENANT} requestedBy=owner`);
});
