import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;

const ALTE_SCHALTER_FAELLE = [
  { name: "gueltige alte Werte", env: { ELEVENLABS_INBOUND_SCOPE: "registrierte_dids", ELEVENLABS_INBOUND_TENANT_IDS: "t_x" } },
  { name: "unbekannter alter Scope", env: { ELEVENLABS_INBOUND_SCOPE: "gibt-es-nicht" } },
];

for (const fall of ALTE_SCHALTER_FAELLE) {
  test(`Start mit ${fall.name}: kein Abbruch, Banner ohne scope und ohne Tenant-Zahl`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const srv = await starteHermesAufPglite({
      env: { ...EL_INBOUND_ACCESS_BOOT_ENV, ...fall.env },
      seed: seedWithTelnyxNumber(),
    });
    try {
      await srv.warteBis(t, () => /Status-Callback:/.test(srv.stdout));
      assert.match(srv.stdout, /Inbound-Sprechpfad/);
      assert.doesNotMatch(srv.stdout, /scope=/);
      assert.doesNotMatch(srv.stdout, /Inbound-EL: /);
      assert.doesNotMatch(srv.stdout, /Inbound-EL-Allowlist/);
      assert.doesNotMatch(srv.stdout, /el_inbound_scope_unknown|ELEVENLABS_INBOUND_SCOPE ist unbekannt/);
    } finally {
      await srv.stop();
    }
  });
}

test("Start mit unvollstaendigem EL-Zugang und alten Schluesseln bricht weiter ab", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: {
      ELEVENLABS_INBOUND_SCOPE: "registrierte_dids",
      ELEVENLABS_INBOUND_TENANT_IDS: "t_x",
      ELEVENLABS_INIT_WEBHOOK_TOKEN: "",
    },
  });
  assert.equal(code, 1);
  assert.match(output, /Start abgebrochen: Der Zugang des EL-Inbound-Wegs ist unvollstaendig: ELEVENLABS_INIT_WEBHOOK_TOKEN fehlt/);
});
