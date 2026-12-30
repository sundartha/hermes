import assert from "node:assert/strict";
import { after, test } from "node:test";

import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_OUTBOUND_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MODELL = "claude-sonnet-5";
const ZIEL = "+4915112345678";
const BRIEFING_TEXT = "Tischreservierung fuer zwei Personen.";
const EINGABE_TOKEN = 1000;
const CACHE_SCHREIB_TOKEN = 2000;
const CACHE_LESE_TOKEN = 4000;
const AUSGABE_TOKEN = 500;
const BRIEFING_TOKEN_MENGE = EINGABE_TOKEN + CACHE_SCHREIB_TOKEN + CACHE_LESE_TOKEN + AUSGABE_TOKEN;

function behandle({ res }) {
  const nachricht = {
    ...makeJsonMessage("msg_briefing_vor_sperre")([toolUse("hintergrund", { summary: BRIEFING_TEXT })]),
    model: MODELL,
    usage: {
      input_tokens: EINGABE_TOKEN,
      cache_creation_input_tokens: CACHE_SCHREIB_TOKEN,
      cache_read_input_tokens: CACHE_LESE_TOKEN,
      output_tokens: AUSGABE_TOKEN,
    },
  };
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify(nachricht));
}

const modell = await starteAnbieterServer(behandle);
after(() => modell.close());

const UMGEBUNG = {
  ANTHROPIC_BASE_URL: modell.url,
  ANTHROPIC_API_KEY: "test-briefing-vor-sperre-key",
  LLM_MODEL: MODELL,
  LLM_BREAKER_THRESHOLD: "1000",
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  PAYMENT_ENABLED: "false",
};

const KI_TOKEN_EREIGNISSE = `SELECT quantity::int AS menge FROM usage_event
  WHERE tenant_id = $1 AND kind = 'ai_token' AND call_id IS NULL`;

test(
  "Anrufstart mit Briefing auf einer Datenbank mit einer Verbindung antwortet, und die Briefing-Token stehen als ai_token-Ereignis im Ledger, auch mit PAYMENT_ENABLED=false",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] });
    const srv = await starteHermesAufTestdatenbank({ seed, env: UMGEBUNG });
    try {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: ZIEL,
          objective: "Tisch reservieren",
          opening_sentence: "Es geht um Folgendes: Tisch reservieren.",
          briefing: "zu zweit",
        }),
      }).catch((fehler) => ({ status: `keine Antwort: ${fehler.message}` }));
      assert.equal(
        antwort.status,
        HTTP_OK,
        "der Anrufstart antwortet: die Briefing-Buchung ist geschrieben, bevor die Anrufsperre genommen wird",
      );
      assert.deepEqual(
        (await srv.sql(KI_TOKEN_EREIGNISSE, [BOOTSTRAP_TENANT_ID])).rows.map((zeile) => zeile.menge),
        [BRIEFING_TOKEN_MENGE],
        "die Briefing-Token stehen als genau ein ai_token-Ereignis im Ledger",
      );
    } finally {
      await srv.stop();
    }
  },
);
