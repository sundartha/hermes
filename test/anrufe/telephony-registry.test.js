import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import {
  voiceControl,
  messaging,
  webhookEvents,
  numberProvisioning,
  voiceRenderer,
  providerFromHeaders,
  inboundSignatureVerifier,
} from "../../src/telephony/registry.ts";
import { PROVIDER, DEFAULT_PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  makeDefaultState,
  createCall,
} from "../../src/store/state-ops.js";

const ANBIETER_ZUGAENGE = [
  ["voiceControl", voiceControl],
  ["messaging", messaging],
  ["webhookEvents", webhookEvents],
  ["voiceRenderer", voiceRenderer],
];

test("Mit FAKE_ORIGINATE waehlt kein Anbieter wirklich, auch nicht ohne oder mit unbekanntem Anbieternamen", async () => {
  config.safety.fakeOriginate = true;
  try {
    for (const provider of [PROVIDER.TELNYX, undefined, "nonsense"]) {
      const { callControlId } = await voiceControl(provider).dialCallControl({});
      assert.match(callControlId, /^fake_cc_/, String(provider));
    }
  } finally {
    config.safety.fakeOriginate = false;
  }
});

test("unbekannter Provider -> Wurf mit Provider-Namen, ohne Secret", () => {
  config.safety.fakeOriginate = false;
  for (const [name, factory] of ANBIETER_ZUGAENGE) {
    assert.throws(() => factory("nonsense"), (e) => {
      assert.match(e.message, /nicht unterstuetzt/, name);
      assert.match(e.message, /nonsense/);
      assert.doesNotMatch(e.message, /token|key|secret/i);
      return true;
    });
  }
  assert.throws(() => numberProvisioning("altanbieter"), /nicht unterstuetzt/);
});

test("inboundSignatureVerifier wirft nie und liefert false", () => {
  config.server.publicUrl = "";
  config.telephony.telnyxPublicKey = "";
  assert.doesNotThrow(() => {
    assert.equal(
      inboundSignatureVerifier().verifyInboundSignature({
        headers: {},
        rawBody: Buffer.from("{}"),
        url: "",
        params: {},
      }),
      false,
    );
    assert.equal(
      inboundSignatureVerifier().verifyInboundSignature({
        headers: { "telnyx-signature-ed25519": "x", "telnyx-timestamp": "1" },
        rawBody: Buffer.from("{}"),
      }),
      false,
    );
  });
});

test("call.provider-Eintrittspfade produzieren nur Enum-Werte", () => {
  assert.equal(providerFromHeaders({ "x-random": "1" }), null);
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const c = createCall(s, {
    direction: "outbound",
    from: "+491",
    to: "+490",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  assert.equal(c.provider, DEFAULT_PROVIDER);
});
