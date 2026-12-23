import assert from "node:assert/strict";
import { test } from "node:test";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { elInboundInitSpawnEnv, isoVor, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const AGENT_ID = "agent_nachschlagen";
const TOKEN_BREITE = 32;
const ANGENOMMEN_VOR_S = 2;
const ANLASS = "Termin vereinbaren";

const AUSGEHENDER_ANRUF = seedCall({
  id: "call_nachschlagen_ausgehend",
  direction: "outbound",
  from: "+15005550006",
  to: "+491737250000",
  goal: ANLASS,
  answeredAt: isoVor(ANGENOMMEN_VOR_S),
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  streamToken: "1".padStart(TOKEN_BREITE, "0"),
  ...begruessungszeile(`Es geht um Folgendes: ${ANLASS}.`),
});

function seedMitAusgehendemAnruf() {
  const seed = spawnSeedWartenderElCall({
    callId: "call_nachschlagen_eingehend",
    bindungsToken: "0".repeat(TOKEN_BREITE),
    answeredVorS: ANGENOMMEN_VOR_S,
  });
  return { ...seed, calls: [...seed.calls, AUSGEHENDER_ANRUF] };
}

const meldeAnrufstart = (srv) =>
  abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: "conv_nachschlagen",
      called_number: AUSGEHENDER_ANRUF.from,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: AUSGEHENDER_ANRUF.streamToken },
    }),
  });

const FAELLE = [
  { lage: "Suche an und Suchschlüssel gesetzt", schalter: "true", schluessel: EXA_SCHLUESSEL_BEISPIEL, erwartet: "available" },
  { lage: "Suche abgeschaltet", schalter: "false", schluessel: EXA_SCHLUESSEL_BEISPIEL, erwartet: "unavailable" },
  { lage: "Suchschlüssel fehlt", schalter: "true", schluessel: "", erwartet: "unavailable" },
];

for (const { lage, schalter, schluessel, erwartet } of FAELLE) {
  test(`Start eines ausgehenden Anrufs, ${lage}: der Sprachagent erfährt, dass Nachschlagen „${erwartet}“ ist`, async () => {
    const srv = await starteHermesAufPglite({
      env: {
        ...elInboundInitSpawnEnv(AGENT_ID),
        ELEVENLABS_TOOL_TOKEN: "el-tool-token-nachschlagen",
        LOOKUP_ENABLED: schalter,
        EXA_API_KEY: schluessel,
      },
      seed: seedMitAusgehendemAnruf(),
    });
    try {
      const antwort = await meldeAnrufstart(srv);
      const text = await antwort.text();
      assert.equal(antwort.status, HTTP_OK, text);
      assert.equal(JSON.parse(text).dynamic_variables.lookup_available, erwartet);
    } finally {
      await srv.stop();
    }
  });
}
