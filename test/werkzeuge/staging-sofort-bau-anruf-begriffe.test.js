import assert from "node:assert/strict";
import { test } from "node:test";

import { stagingBauen } from "../../tools/deploy-weg/staging.mjs";

const PUSH = "push";
const SOFORT = { bauen: true, bauart: "pfade" };

const ANRUF_BEGRIFFE = [
  "src/begriffe/failure-reason.ts",
  "src/begriffe/sip-call-id.ts",
  "src/begriffe/number-denylist.ts",
  "src/begriffe/call-memory.ts",
  "src/begriffe/call-result.ts",
  "src/begriffe/inbound-bridge-state.ts",
  "src/begriffe/inbound-path-decision.ts",
  "src/begriffe/llm-provider.ts",
  "src/begriffe/anrufe.ts",
  "src/begriffe/anrufstart.ts",
  "src/utils/ergebnis-oder-null.ts",
];

const NUMMERNREGISTRIERUNG = [
  "src/nummern/inbound-trunk-beleg.ts",
  "src/nummern/nummern-port.ts",
  "src/nummern/nummern-registrierung.ts",
];

const MCP_ROUTEN = ["src/mcp/routen/mcp.js", "src/mcp/routen/intern-probe-mcp.js"];

const KUNDENKONTO = ["src/kundenkonto/routen/api-onboard.js", "src/kundenkonto/request-tenant.js"];

const BISHER_SOFORT = [
  "src/anrufe/call-finish.ts",
  "src/anrufe/routen/voice.ts",
  "src/routes/stripe-webhook.ts",
  "src/elevenlabs/convai.ts",
  "src/elevenlabs/agent-stimme.ts",
  "src/anrufe/eingang.ts",
  "scripts/anruf-probe/anrufer.mjs",
];

for (const pfad of [...ANRUF_BEGRIFFE, ...NUMMERNREGISTRIERUNG, ...MCP_ROUTEN, ...KUNDENKONTO]) {
  test(`Staging-Sofortbau: ein Merge, der nur ${pfad} ändert, baut Staging sofort wie am alten Ort`, () => {
    assert.deepEqual(
      stagingBauen({ ereignis: PUSH, merges: [[pfad]] }),
      SOFORT,
      `eine Änderung nur an ${pfad} baut Staging sofort (STAGING_SOFORT_PFADE)`,
    );
  });
}

for (const pfad of BISHER_SOFORT) {
  test(`Staging-Sofortbau: ein Merge, der nur ${pfad} ändert, baut Staging weiter sofort`, () => {
    assert.deepEqual(stagingBauen({ ereignis: PUSH, merges: [[pfad]] }), SOFORT);
  });
}

test("Staging-Sofortbau: ein einzelner Merge nur an einem anderen Kleinhelfer unter src/utils/ baut nicht sofort", () => {
  assert.deepEqual(stagingBauen({ ereignis: PUSH, merges: [["src/utils/zeitquelle.ts"]] }), { bauen: false, anzahl: 1 });
});
