import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, begruessungszeile, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const GRENZE = { timeout: 120_000 };
const AGENT_ID = "agent_6125";
const ABSENDER = "+15005550006";
const EIGENE_NUMMER = "+491737256125";
const FREMDE_NUMMER = "+491737250000";
const MANDANT_ID = seedCall().tenantId;

const angenommenerAnruf = (angaben) =>
  seedCall({
    direction: "outbound",
    from: ABSENDER,
    goal: "Tisch 4711 reservieren",
    answeredAt: "2026-01-01T10:00:00.000Z",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    ...angaben,
  });

const AN_EIGENE_NUMMER = angenommenerAnruf({
  id: "call_6125_eigene",
  to: EIGENE_NUMMER,
  calleeIsOwner: true,
  language: "ar",
  streamToken: "6125".padStart(32, "0"),
  ...begruessungszeile("Here's what I'm calling about: Tisch 4711 reservieren."),
});
const AN_FREMDE_NUMMER = angenommenerAnruf({
  id: "call_6125_fremde",
  to: FREMDE_NUMMER,
  streamToken: "6126".padStart(32, "0"),
  ...begruessungszeile("Tisch 4711 reservieren."),
});

let srv;

before(async () => {
  const inbound = spawnSeedWartenderElCall({ callId: "call_6125_inbound", bindungsToken: "0".repeat(32), answeredVorS: 2 });
  srv = await starteHermesAufTestdatenbank({
    env: elInboundInitSpawnEnv(AGENT_ID),
    seed: {
      ...inbound,
      tenants: [{ id: MANDANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME, privateNumber: EIGENE_NUMMER }],
      calls: [...inbound.calls, AN_EIGENE_NUMMER, AN_FREMDE_NUMMER],
    },
  });
}, GRENZE);

after(() => srv?.stop());

async function eroeffnungFuer({ id, streamToken }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify({ agent_id: AGENT_ID, conversation_id: `conv_${id}`, called_number: ABSENDER, sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: streamToken } }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  const { conversation_config_override: gespraech, dynamic_variables: variablen } = JSON.parse(text);
  return { firstMessage: gespraech.agent.first_message, variable: variablen.eroeffnung };
}

const auftragStehtNichtImProtokoll = () =>
  assert.ok(!srv.stdout.includes("Tisch 4711"), "die Ziffern aus dem Auftrag des Kunden stehen im Protokoll des Servers");

test("6125-A5: Ruft Hermes die bestaetigte eigene Nummer des Kunden an, spricht der Agent den Auftrag selbst als ersten Satz, und seine Ziffern stehen nicht im Protokoll", GRENZE, async () => {
  const { firstMessage } = await eroeffnungFuer(AN_EIGENE_NUMMER);
  assert.match(String(firstMessage), /Tisch 4711 reservieren/);
  auftragStehtNichtImProtokoll();
});

test("6125-A6: Ruft Hermes eine fremde Nummer an, kommt die Eroeffnung als Variable statt als eigener erster Satz, und die Ziffern des Auftrags stehen nicht im Protokoll", GRENZE, async () => {
  const { firstMessage, variable } = await eroeffnungFuer(AN_FREMDE_NUMMER);
  assert.equal(firstMessage, undefined);
  assert.match(String(variable), /Tisch 4711 reservieren/);
  auftragStehtNichtImProtokoll();
});
