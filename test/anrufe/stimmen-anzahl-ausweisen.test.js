import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { stimmenAnzahlVon } from "../../src/elevenlabs/wirksame-stimme.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { EL_OUTBOUND_AGENT_ID_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { fuegeBestandszeileEin } from "../gemeinsam/testdatenbank-bestand.js";
import { EL_OUTBOUND_BOOT_ENV, mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const META_SCHLUESSEL = "hermes/stimmen_anzahl";
const TENANT = "t_stimmen";
const SUB = "sub-stimmen";
const EIGENE_NUMMER = "+15005550006";
const STIMME_VON_HERMES = "cqPdIo76zSHFDcSZpFov";
const FREMDE_STIMME = "stimme_des_agenten_beim_anbieter";
const AGENT_PFAD = `/v1/convai/agents/${EL_OUTBOUND_AGENT_ID_BEISPIEL}`;
const GESPRAECH_PFAD = /^\/v1\/convai\/conversations\/([^/?]+)/;

const freigabe = (voiceId) => ({ platform_settings: { overrides: { conversation_config_override: { tts: { voice_id: voiceId } } } } });
const agent = (eigene, freigegeben) => ({ conversation_config: { tts: { voice_id: eigene } }, ...freigabe(freigegeben) });

const umgebung = {};
let nummer = 0;

async function starteAnbieter() {
  const anbieter = { agentAntwort: null, agentAbfragen: 0 };
  const antworte = (req) => {
    if (req.url === AGENT_PFAD) {
      anbieter.agentAbfragen += 1;
      return anbieter.agentAntwort;
    }
    if (req.method === "DELETE") return {};
    const kennung = GESPRAECH_PFAD.exec(req.url)?.[1];
    const { metadata } = CONVERSATION_DONE_WITH_ANALYSIS;
    const phoneCall = { ...metadata.phone_call, call_id: `otb_${kennung}` };
    return { ...CONVERSATION_DONE_WITH_ANALYSIS, conversation_id: kennung, metadata: { ...metadata, phone_call: phoneCall } };
  };
  const server = http.createServer((req, res) => {
    req.resume();
    const koerper = antworte(req);
    res.writeHead(koerper === null ? HTTP_FEHLER : HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(koerper ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  anbieter.url = `http://127.0.0.1:${server.address().port}`;
  anbieter.close = () => new Promise((resolve) => server.close(resolve));
  return anbieter;
}

before(async () => {
  umgebung.anbieter = await starteAnbieter();
  umgebung.idp = await startIdp();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: umgebung.idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ELEVENLABS_API_BASE: umgebung.anbieter.url,
      ELEVENLABS_RESULT_POLL_MS: "100",
      FRISTEN_TAKT_MS: "40",
    },
    seed: seedState({
      tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Stimmen Kunde", ...kontingentSaat() }],
      profiles: { [TENANT]: planProfileFor("business") },
    }),
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.idp?.close();
  await umgebung.anbieter?.close();
}, GRENZE);

async function legeLaufendenAnrufAn(id, { richtung, mitVorspann }) {
  const jetzt = isoVor(0);
  const eingehend = richtung === "inbound";
  const gegenstelle = neueAnrufNummer((nummer += 1));
  const werte = {
    id,
    tenantId: TENANT,
    direction: richtung,
    provider: "telnyx",
    twilioSid: `v3:${id}`,
    streamToken: `token-${id}`,
    from: eingehend ? gegenstelle : EIGENE_NUMMER,
    to: eingehend ? EIGENE_NUMMER : gegenstelle,
    status: "active",
    language: "de",
    maxDurationS: 3600,
    costProfile: eingehend ? KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI : KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    startedAt: jetzt,
    answeredAt: jetzt,
    bridgedAt: mitVorspann ? jetzt : null,
    elevenlabsConversationId: `conv_${id}`,
    elBoundAt: jetzt,
  };
  await fuegeBestandszeileEin({ query: umgebung.srv.sql }, "calls", { werte, pfad: id });
  await setzeFrist(umgebung.srv.sql, { callId: id, art: "abfrage", um: jetzt });
}

async function frageWerkzeug(name, id) {
  const token = await umgebung.idp.sign({ sub: SUB });
  return readToolResult(await mcpPost(`${umgebung.srv.localUrl}/mcp`, token, toolCall(name, { call_id: id, language: "de" })));
}

async function antwortenNachDemEnde(t, id, { agentAntwort, ...anruf }) {
  const { anbieter, srv } = umgebung;
  anbieter.agentAntwort = agentAntwort;
  const abfragenVorher = anbieter.agentAbfragen;
  await legeLaufendenAnrufAn(id, anruf);
  await srv.warteBis(t, async () => (await srv.leseSpeicher()).calls.some((call) => call.id === id && call.status === "completed"));
  assert.ok(anbieter.agentAbfragen > abfragenVorher, "Hermes fragt den Agenten beim Anbieter ab");
  const antworten = [];
  for (const name of ["get_call_status", "get_call_result"]) antworten.push({ name, antwort: await frageWerkzeug(name, id) });
  const { structuredContent: anrufstand } = antworten[0].antwort;
  assert.equal(anrufstand.status, "completed", "get_call_status meldet das normale Ende");
  return antworten;
}

const FREMD = agent(FREMDE_STIMME, false);
const OHNE_STIMME = { conversation_config: { tts: {} } };

const AGENTEN = [
  { name: "der Agent hat die Stimme von Hermes", agentAntwort: agent(STIMME_VON_HERMES, false), mitVorspann: 1, ohneVorspann: 1 },
  { name: "der Agent spricht mit eigener Stimme", agentAntwort: FREMD, mitVorspann: 2, ohneVorspann: 1 },
  { name: "der Agent übernimmt die Stimme von Hermes", agentAntwort: agent(FREMDE_STIMME, true), mitVorspann: 1, ohneVorspann: 1 },
  { name: "der Agent hat keine Konfiguration", agentAntwort: {}, mitVorspann: null, ohneVorspann: null },
  { name: "der Agent hat keine Konfiguration, gibt die Stimme aber frei", agentAntwort: freigabe(true), mitVorspann: null, ohneVorspann: null },
  { name: "der Agent nennt keine Stimme", agentAntwort: OHNE_STIMME, mitVorspann: null, ohneVorspann: null },
  { name: "der Agent nennt keine Stimme, gibt sie aber frei", agentAntwort: { ...OHNE_STIMME, ...freigabe(true) }, mitVorspann: null, ohneVorspann: null },
  { name: "die Stimme des Agenten ist leer", agentAntwort: agent("", false), mitVorspann: null, ohneVorspann: null },
  { name: "die Stimme des Agenten ist leer, aber freigegeben", agentAntwort: agent("", true), mitVorspann: null, ohneVorspann: null },
];

for (const { name, agentAntwort, mitVorspann, ohneVorspann } of AGENTEN)
  test(`Anzahl der Stimmen im Anruf, ${name}: mit Vorspann ${mitVorspann ?? "unbekannt"}, ohne Vorspann ${ohneVorspann ?? "unbekannt"}`, () => {
    const anzahl = (vorspannGespielt) => stimmenAnzahlVon({ angefordert: STIMME_VON_HERMES, agent: agentAntwort, vorspannGespielt });
    assert.deepEqual({ mitVorspann: anzahl(true), ohneVorspann: anzahl(false) }, { mitVorspann, ohneVorspann });
  });

const ANRUFE = [
  { id: "stimmen_ausgehend", name: "ausgehend mit Vorspann, der Agent spricht mit eigener Stimme", richtung: "outbound", mitVorspann: true, erwartet: 2 },
  { id: "stimmen_eingehend", name: "eingehend, der Agent spricht mit eigener Stimme", richtung: "inbound", mitVorspann: false, erwartet: 1 },
];

for (const { id, name, erwartet, ...anruf } of ANRUFE)
  test(`get_call_status und get_call_result nennen ${erwartet} als Anzahl der Stimmen, aber keine Stimmenkennung: ${name}`, GRENZE, async (t) => {
    for (const { name: werkzeug, antwort } of await antwortenNachDemEnde(t, id, { ...anruf, agentAntwort: FREMD })) {
      assert.equal(antwort._meta[META_SCHLUESSEL], erwartet, werkzeug);
      assert.equal("stimmen_anzahl" in antwort.structuredContent, false, `${werkzeug}: die Anzahl steht nur in _meta`);
      const text = JSON.stringify(antwort);
      for (const intern of [FREMDE_STIMME, STIMME_VON_HERMES, "bridgedAt"]) assert.equal(text.includes(intern), false, `${werkzeug} enthält ${intern}`);
    }
  });

test("Kann Hermes den Agenten beim Anbieter nicht abfragen, endet der Anruf normal, und die Anzahl der Stimmen fehlt", GRENZE, async (t) => {
  for (const { name: werkzeug, antwort } of await antwortenNachDemEnde(t, "stimmen_abfrage_scheitert", { richtung: "outbound", mitVorspann: true, agentAntwort: null }))
    assert.equal(META_SCHLUESSEL in (antwort._meta ?? {}), false, werkzeug);
});
