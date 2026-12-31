import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EL_OUTBOUND_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAttrappe } from "./attrappen-server.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { planProfileFor } from "../../src/begriffe/plans.ts";

const HTTP_OK = 200;
const ZIEL = "+4915112345678";
const KUNDE = "kunde-mit-tarif";
const ANRUFE_JE_STUNDE = 5;
const ABSENDER = "+4930901820";

let anfragen = [];

const hintergrundAntwort = {
  id: "msg_lookup",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5",
  content: [{ type: "tool_use", id: "tu_h", name: "hintergrund", input: { summary: "Kurz." } }],
  stop_reason: "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 11, output_tokens: 7 },
};

const attrappe = await starteAttrappe((req, res) => {
  let raw = "";
  req.on("data", (teil) => (raw += teil));
  req.on("end", () => {
    anfragen.push(JSON.parse(raw));
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(hintergrundAntwort));
  });
});
after(() => attrappe.close());

const BRIEFING_ENV = {
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID, KUNDE]),
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  LLM_MAX_RETRIES: "2",
  LLM_BACKOFF_MS: "1",
};

async function systemtextDesBriefings({ exaSchluessel }) {
  anfragen = [];
  const srv = await starteHermesAufTestdatenbank({
    env: { ANTHROPIC_BASE_URL: attrappe.url, ...BRIEFING_ENV, EXA_API_KEY: exaSchluessel },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" },
        { id: KUNDE, status: "active", ownerName: "Kunde mit Tarif", kycLevel: "id_verified", ...kontingentSaat() },
      ],
      numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: ABSENDER })],
      profiles: { [KUNDE]: { ...planProfileFor("starter"), maxCallsPerHour: ANRUFE_JE_STUNDE } },
    }),
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-internal-identity": "kunde", "x-internal-tenant": KUNDE },
      body: JSON.stringify({ to: ZIEL, objective: "Oeffnungszeiten erfragen", opening_sentence: satzAusAuftrag("Oeffnungszeiten erfragen") }),
    });
    assert.equal(res.status, HTTP_OK, await res.clone().text());
    assert.equal(anfragen.length, 1);
    return anfragen[0].system;
  } finally {
    await srv.stop();
  }
}

const genannteWerkzeuge = (system) => ["end_call", "take_message", "look_up"].filter((name) => system.includes(name));

test("Briefing-Lookup-1: mit Exa-Schluessel erfaehrt das Briefing eines Kunden, dass der Assistent auch nachschlagen kann", async () => {
  const system = await systemtextDesBriefings({ exaSchluessel: EXA_SCHLUESSEL_BEISPIEL });
  assert.deepEqual(genannteWerkzeuge(system), ["end_call", "take_message", "look_up"]);
});

test("Briefing-Lookup-3: ohne Exa-Schluessel nennt das Briefing look_up nicht", async () => {
  const system = await systemtextDesBriefings({ exaSchluessel: "" });
  assert.deepEqual(genannteWerkzeuge(system), ["end_call", "take_message"]);
});
