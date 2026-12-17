import assert from "node:assert/strict";
import http from "node:http";
import { describe, test } from "node:test";

import { planProfileFor } from "../../src/plans.ts";
import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { EL_OUTBOUND_AGENT_ID_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import {
  EL_OUTBOUND_BOOT_ENV,
  mcpPost,
  readToolResult,
  seedCall,
  seedState,
  startIdp,
  toolCall,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const HTTP_OK = 200;
const GLEICHZEITIGE_SERVER = 3;
const HTTP_FEHLER = 500;
const ZEITGRENZE_MS = 240_000;
const POLL_TAKT_MS = 100;
const META_SCHLUESSEL = "hermes/stimmen_anzahl";
const TENANT = "t_stimmen";
const SUB = "sub-stimmen";
const CALL_ID = "call_stimmen_5004";
const DEUTSCHE_STIMME = "cqPdIo76zSHFDcSZpFov";
const FREMDE_STIMME = "stimme_des_agenten_beim_anbieter";
const EINS = 1;
const ZWEI = 2;
const GESPRAECH_LAEUFT = "in-progress";
const BEENDETER_ANRUF_SQL = "SELECT id FROM call WHERE id = $1 AND status = 'completed'";
const AGENT_PFAD = `/v1/convai/agents/${EL_OUTBOUND_AGENT_ID_BEISPIEL}`;

const agent = ({ eigene, ueberschreibbar }) => ({
  conversation_config: { tts: { voice_id: eigene } },
  platform_settings: { overrides: { conversation_config_override: { tts: { voice_id: ueberschreibbar } } } },
});

async function starteAnbieter(agentAntwort, { zurueckhalten = false } = {}) {
  const anbieter = { agentGets: 0, gespraechFertig: !zurueckhalten };
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.url === AGENT_PFAD) {
      anbieter.agentGets += EINS;
      if (agentAntwort === null) {
        res.writeHead(HTTP_FEHLER, { "content-type": "application/json" });
        return res.end("{}");
      }
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      return res.end(JSON.stringify(agentAntwort));
    }
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    const gespraech = anbieter.gespraechFertig ? CONVERSATION_DONE_WITH_ANALYSIS : { ...CONVERSATION_DONE_WITH_ANALYSIS, status: GESPRAECH_LAEUFT };
    res.end(JSON.stringify(req.method === "DELETE" ? {} : gespraech));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  anbieter.url = `http://127.0.0.1:${server.address().port}`;
  anbieter.close = () => new Promise((resolve) => server.close(resolve));
  return anbieter;
}

function anrufDerRichtung(richtung) {
  const jetzt = new Date().toISOString();
  const eingehend = richtung === "inbound";
  return seedCall({
    id: CALL_ID,
    tenantId: TENANT,
    direction: richtung,
    provider: "telnyx",
    twilioSid: `v3:${CALL_ID}`,
    from: eingehend ? "+4915112345678" : "+15005550006",
    to: eingehend ? "+15005550006" : "+4915112345678",
    language: "de",
    maxDurationS: 3600,
    costProfile: eingehend ? KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI : KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: jetzt,
    startedAt: jetzt,
    elevenlabsConversationId: CONVERSATION_DONE_WITH_ANALYSIS.conversation_id,
    elBoundAt: jetzt,
    ...(eingehend ? {} : { bridgedAt: jetzt }),
    fristAbfrageAt: jetzt,
    ...(eingehend ? { elNachlaufStartedAt: jetzt } : {}),
  });
}

const warteBisAnrufBeendet = (t, srv) =>
  srv.warteBis(t, async () => (await srv.sql(BEENDETER_ANRUF_SQL, [CALL_ID])).rows.length === EINS);

async function mitAnruf(t, { richtung, agentAntwort }, lauf) {
  const anbieter = await starteAnbieter(agentAntwort);
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ELEVENLABS_API_BASE: anbieter.url,
      ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
      FRISTEN_TAKT_MS: "40",
    },
    seed: seedState({
      tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Stimmen Kunde", ...kontingentSaat() }],
      profiles: { [TENANT]: planProfileFor("business") },
      calls: [anrufDerRichtung(richtung)],
    }),
  });
  const werkzeug = async (name) =>
    readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), toolCall(name, { call_id: CALL_ID, language: "de" })));
  try {
    await warteBisAnrufBeendet(t, srv);
    await lauf({ werkzeug, anbieter });
  } finally {
    await srv.stop();
    await idp.close();
    await anbieter.close();
  }
}

const FAELLE = [
  { name: "Agent hat dieselbe Stimme wie der Vorspann: eine Stimme", agentAntwort: agent({ eigene: DEUTSCHE_STIMME, ueberschreibbar: false }), erwartet: EINS },
  { name: "Agent gibt tts.voice_id nicht frei und spricht mit eigener Stimme (Fall 5183): ausgehend zwei Stimmen, eingehend eine Stimme", agentAntwort: agent({ eigene: FREMDE_STIMME, ueberschreibbar: false }), erwartet: ZWEI, erwartetEingehend: EINS },
  { name: "Agent gibt tts.voice_id frei: die angeforderte Stimme gilt, eine Stimme", agentAntwort: agent({ eigene: FREMDE_STIMME, ueberschreibbar: true }), erwartet: EINS },
];

describe("Stimmen-Anzahl eines laufenden Anrufs", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  for (const richtung of ["outbound", "inbound"]) {
    for (const fall of FAELLE) {
      test(`get_call_status und get_call_result (${richtung}): ${fall.name}`, { timeout: ZEITGRENZE_MS }, async (t) => {
        await mitAnruf(t, { richtung, agentAntwort: fall.agentAntwort }, async ({ werkzeug, anbieter }) => {
          assert.ok(anbieter.agentGets >= EINS, "der Agent wird beim Anbieter gelesen");
          const erwartet = richtung === "inbound" ? (fall.erwartetEingehend ?? fall.erwartet) : fall.erwartet;
          const status = await werkzeug("get_call_status");
          const ergebnis = await werkzeug("get_call_result");
          assert.equal(status.structuredContent.status, "completed");
          assert.equal(status._meta[META_SCHLUESSEL], erwartet);
          assert.equal(ergebnis._meta[META_SCHLUESSEL], erwartet);
          assert.equal("stimmen_anzahl" in status.structuredContent, false);
          assert.equal("stimmen_anzahl" in ergebnis.structuredContent, false);
        });
      });
    }
  }

  test("scheitert die Agentenabfrage, endet der Anruf trotzdem und stimmen_anzahl fehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAnruf(t, { richtung: "outbound", agentAntwort: null }, async ({ werkzeug }) => {
      const status = await werkzeug("get_call_status");
      const ergebnis = await werkzeug("get_call_result");
      assert.equal(status.structuredContent.status, "completed");
      assert.equal(META_SCHLUESSEL in (status._meta ?? {}), false);
      assert.equal(META_SCHLUESSEL in ergebnis._meta, false);
    });
  });

  test("keine voice_id steht in der Ausgabe der Werkzeuge", { timeout: ZEITGRENZE_MS }, async (t) => {
    const antwort = agent({ eigene: FREMDE_STIMME, ueberschreibbar: false });
    await mitAnruf(t, { richtung: "outbound", agentAntwort: antwort }, async ({ werkzeug }) => {
      for (const name of ["get_call_status", "get_call_result"]) {
        const ausgabe = await werkzeug(name);
        assert.equal(ausgabe._meta[META_SCHLUESSEL], ZWEI);
        const text = JSON.stringify(ausgabe);
        assert.equal(text.includes(FREMDE_STIMME), false);
        assert.equal(text.includes(DEUTSCHE_STIMME), false);
      }
    });
  });

  for (const [name, antwort] of [
    ["Agent ohne Konfiguration", {}],
    ["Agent ohne Stimme in der Konfiguration", { conversation_config: { tts: {} } }],
    ["Agent mit leerer Stimmenkennung", { conversation_config: { tts: { voice_id: "" } } }],
  ]) {
    test(`${name}: stimmen_anzahl fehlt, auch wenn das Override freigegeben ist`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const mitFreigabe = { ...antwort, platform_settings: { overrides: { conversation_config_override: { tts: { voice_id: true } } } } };
      for (const agentAntwort of [antwort, mitFreigabe]) {
        await mitAnruf(t, { richtung: "outbound", agentAntwort }, async ({ werkzeug }) => {
          const status = await werkzeug("get_call_status");
          const ergebnis = await werkzeug("get_call_result");
          assert.equal(META_SCHLUESSEL in (status._meta ?? {}), false);
          assert.equal(META_SCHLUESSEL in ergebnis._meta, false);
        });
      }
    });
  }
});

const FRANZOESISCHE_STIMME = "WeAAwKYcS06VmXw086yZ";
const EIGENE_NUMMER = "+15005550006";
const NUMMER_ID = "num_stimme";

async function mitEigenerNummer(t, { richtung, sprache, agentAntwort }, lauf) {
  const anbieter = await starteAnbieter(agentAntwort, { zurueckhalten: true });
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ELEVENLABS_API_BASE: anbieter.url,
      ELEVENLABS_RESULT_POLL_MS: String(POLL_TAKT_MS),
      FRISTEN_TAKT_MS: "40",
    },
    seed: seedState({
      tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Stimmen Kunde", ...kontingentSaat() }],
      profiles: { [TENANT]: planProfileFor("business") },
      numbers: [{ id: NUMMER_ID, e164: EIGENE_NUMMER, tenantId: TENANT, provider: "telnyx", status: "active", providerNumberId: null }],
      calls: [{ ...anrufDerRichtung(richtung), language: undefined }],
    }),
    ownerNumber: null,
  });
  try {
    anbieter.gespraechFertig = true;
    await warteBisAnrufBeendet(t, srv);
    const token = await idp.sign({ sub: SUB });
    const frage = async (name) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall(name, { call_id: CALL_ID, language: sprache })));
    await frage("get_call_status");
    await lauf((await frage("get_call_result"))._meta[META_SCHLUESSEL]);
  } finally {
    await srv.stop();
    await idp.close();
    await anbieter.close();
  }
}

describe("Stimmen-Anzahl je Sprache der Abfrage", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("get_call_result (outbound): die Abfrage auf Französisch fordert die eine Stimme an, zwei Stimmen, weil der Agent die französische Stimme führt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const agentAntwort = agent({ eigene: FRANZOESISCHE_STIMME, ueberschreibbar: false });
    await mitEigenerNummer(t, { richtung: "outbound", sprache: "fr", agentAntwort }, async (anzahl) => assert.equal(anzahl, ZWEI));
  });

  test("get_call_result (outbound): die Abfrage auf Deutsch fordert die eine Stimme an, zwei Stimmen, weil der Agent die französische Stimme führt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const agentAntwort = agent({ eigene: FRANZOESISCHE_STIMME, ueberschreibbar: false });
    await mitEigenerNummer(t, { richtung: "outbound", sprache: "de", agentAntwort }, async (anzahl) => assert.equal(anzahl, ZWEI));
  });

  test("get_call_result (inbound): die Abfrage auf Französisch zur angerufenen Nummer gibt eine Stimme aus", { timeout: ZEITGRENZE_MS }, async (t) => {
    const agentAntwort = agent({ eigene: FRANZOESISCHE_STIMME, ueberschreibbar: false });
    await mitEigenerNummer(t, { richtung: "inbound", sprache: "fr", agentAntwort }, async (anzahl) => assert.equal(anzahl, EINS));
  });
});
