import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";


const AUFTRAGGEBER = "Max Mustermann";
const VORNAME = "Max";
const EIGENE_NUMMER = "+491713920014";
const SATZ_DRITTE = "Ich rufe an, um einen Termin für Samstag zu vereinbaren.";

const mandant = () => ({
  id: BOOTSTRAP_TENANT_ID,
  status: "active",
  ownerName: AUFTRAGGEBER,
  firstName: VORNAME,
  privateNumber: EIGENE_NUMMER,
});

const AGENT_ID = "agent_vorlage_begruessung";
const HTTP_OK = 200;
const ABSENDER = "+15005550006";
const DRITTE_NUMMER = "+4915112347014";
const ANGENOMMEN_UM = new Date("2026-01-01T10:00:00Z").toISOString();
const BINDUNG = "3".padStart(32, "0");
const BINDUNG_OHNE_NAMEN = "4".padStart(32, "0");
const MANDANT_OHNE_NAMEN = "tenant_ohne_namen";

const gesaeterAnruf = ({ id, tenantId = BOOTSTRAP_TENANT_ID, to, bindung, extra = {} }) =>
  seedCall({
    id,
    tenantId,
    direction: "outbound",
    from: ABSENDER,
    to,
    goal: "Termin vereinbaren",
    language: "de",
    answeredAt: ANGENOMMEN_UM,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: bindung,
    ...begruessungszeile(SATZ_DRITTE),
    ...extra,
  });

const ANRUF_OHNE_VORSPANN = gesaeterAnruf({ id: "call_vorlage_ohne_vorspann", to: DRITTE_NUMMER, bindung: BINDUNG });
const ANRUF_EIGENE_NUMMER_OHNE_NAMEN = gesaeterAnruf({
  id: "call_vorlage_ohne_namen",
  tenantId: MANDANT_OHNE_NAMEN,
  to: EIGENE_NUMMER,
  bindung: BINDUNG_OHNE_NAMEN,
  extra: { calleeIsOwner: true },
});

describe("Init im Weg ohne Vorspann", () => {
  let srv;

  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: elInboundInitSpawnEnv(AGENT_ID),
      seed: seedState({
        tenants: [mandant(), { id: MANDANT_OHNE_NAMEN, status: "active", privateNumber: EIGENE_NUMMER }],
        calls: [ANRUF_OHNE_VORSPANN, ANRUF_EIGENE_NUMMER_OHNE_NAMEN],
      }),
    });
  });

  after(async () => {
    await srv.stop();
  });

  async function init(call) {
    const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      body: JSON.stringify({
        agent_id: AGENT_ID,
        conversation_id: `conv_${call.id}`,
        called_number: ABSENDER,
        sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
      }),
    });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, `der Init startet den Anruf: ${text}`);
    return JSON.parse(text);
  }

  test("Anruf an Dritte ohne Vorspann: eroeffnung_gesagt ist die erste Nachricht des Agenten", async () => {
    const { dynamic_variables: variablen } = await init(ANRUF_OHNE_VORSPANN);
    const ersteNachricht = "Hallo, hier ist Hermes. Ich rufe an, um einen Termin für Samstag zu vereinbaren – ich bin der KI-Assistent von Max Mustermann, und ich fasse das Gespräch für Max zusammen.";
    assert.equal(variablen.eroeffnung, ersteNachricht);
    assert.equal(variablen.eroeffnung_gesagt, ersteNachricht, "auch ohne Vorspann kennt der Agent die gesprochene Begrüßung über eroeffnung_gesagt");
  });

  test("Anruf an die eigene Nummer eines Mandanten ohne Namen: gesprochen wird die Begrüßung für Dritte samt KI-Hinweis", async () => {
    const { dynamic_variables: variablen } = await init(ANRUF_EIGENE_NUMMER_OHNE_NAMEN);
    const ersteNachricht = "Hallo, hier ist Hermes. Ich rufe an, um einen Termin für Samstag zu vereinbaren – ich bin der KI-Assistent von meinem Auftraggeber, und ich fasse das Gespräch für meinen Auftraggeber zusammen.";
    assert.equal(variablen.eroeffnung, ersteNachricht);
  });
});
