import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { elInboundInitSpawnEnv, isoVor, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteSchaltbarenAnbieter, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const MODELL_OHNE_TAGS = "eleven_v4_turbo";
const GRUND = "klammer_im_sprechtext";
const KENNUNG = "klammer6441";
const MANDANT = "t_einzeln";
const AGENT_ID = "agent_klammer6441";
const ANLASS = "Ich rufe an [wegen eines Termins.";
const BINDUNG = "6441".padStart(32, "0");
const ANNAHME_VOR_S = 2;
const ANRUFE_JE_STUNDE = 100;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const ZEITGRENZE_MS = 120_000;
const WAHL_PFAD = "/v2/calls";

const istTts = (pfad) => pfad.startsWith("/v1/text-to-speech/");

async function amServer({ seed, env = {} }, lauf) {
  const pfade = [];
  const protokolliere = (anfrage, antwort) => {
    pfade.push(anfrage.url);
    anfrage.resume();
    antwort.end();
  };
  const anbieter = await starteSchaltbarenAnbieter(protokolliere, KENNUNG, [MANDANT]);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...anbieter.env, ...elInboundInitSpawnEnv(AGENT_ID), ELEVENLABS_MODEL: MODELL_OHNE_TAGS, ...env },
    seed,
  });
  const sende = (pfad, { headers, body }) =>
    abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers, body });
  const sendeJson = (pfad, kopf, inhalt) =>
    sende(pfad, { headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(inhalt) });
  const starteGespraech = (call, calledNumber) =>
    sendeJson(
      "/webhooks/elevenlabs/init",
      { "x-hermes-init-token": EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      {
        agent_id: AGENT_ID,
        conversation_id: `conv_${call.id}`,
        called_number: calledNumber,
        sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
      },
    );
  try {
    await lauf({ srv, pfade, sende, sendeJson, starteGespraech });
  } finally {
    await srv.stop();
    await anbieter.close();
  }
}

const mandantSeed = (ownerName) =>
  seedState({
    tenants: [{ id: MANDANT, status: "active", kycLevel: "card", ownerName, firstName: "Jonas", country: "DE" }],
    numbers: [vorspannSeedNummer({ tenantId: MANDANT, nummer: "+4915112464410" })],
    profiles: { [MANDANT]: { maxCallsPerHour: ANRUFE_JE_STUNDE } },
  });

test("Anruf bei offener Klammer im Namen: 400 klammer_im_sprechtext ohne Wahl, ohne TTS und ohne Datensatz", async () => {
  await amServer({ seed: mandantSeed("Jonas [Beispiel") }, async ({ srv, pfade, sendeJson }) => {
    const antwort = await sendeJson(
      "/api/calls",
      { "x-internal-tenant": MANDANT },
      {
        to: "+4915112464419",
        objective: "Termin am Donnerstag vereinbaren",
        opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
      },
    );
    const inhalt = await antwort.json();
    assert.equal(inhalt.reason, GRUND, JSON.stringify(inhalt));
    assert.equal(antwort.status, HTTP_BAD_REQUEST);
    assert.deepEqual(pfade.filter((pfad) => istTts(pfad) || pfad === WAHL_PFAD), []);
    assert.deepEqual((await srv.leseSpeicher()).calls, []);
  });
});

test("Init ausgehend mit offener Klammer in der Anlasszeile: 500 intern und der Anruf bleibt ungebunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const call = seedCall({
    id: "call_klammer6441_aus",
    tenantId: MANDANT,
    answeredAt: isoVor(ANNAHME_VOR_S),
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: BINDUNG,
    openingLine: ANLASS,
    openingLineSha256: createHash("sha256").update(ANLASS, "utf8").digest("hex"),
  });
  const seed = { ...mandantSeed("Jonas Beispiel"), calls: [call] };
  await amServer({ seed }, async ({ srv, starteGespraech }) => {
    const antwort = await starteGespraech(call, call.from);
    assert.deepEqual(await antwort.json(), { error: "intern" });
    assert.equal(antwort.status, HTTP_SERVER_ERROR);
    await srv.warteBis(t, () => new RegExp(`antwort call=${call.id} status=${HTTP_SERVER_ERROR}`).test(srv.stdout));
    assert.ok(srv.stdout.includes(`[el-init] fehler: ${GRUND}`), srv.stdout);
    assert.ok(!srv.stdout.includes(`gebunden call=${call.id}`), srv.stdout);
  });
});

test("Init eingehend mit schliessender Klammer im Namen: 404 und der Rueckfallsatz kommt ohne Klammer und ohne TTS", { timeout: ZEITGRENZE_MS }, async (t) => {
  const [wartend] = spawnSeedWartenderElCall({
    callId: "call_klammer6441_in",
    bindungsToken: BINDUNG,
    answeredVorS: ANNAHME_VOR_S,
  }).calls;
  const call = { ...wartend, language: "de" };
  const seed = {
    ...seedState({ tenants: [{ id: "owner", status: "active", ownerName: "Jonas ]Beispiel", firstName: "Jonas" }] }),
    calls: [call],
  };
  const env = { ELEVENLABS_PLAY_TTS_ENABLED: "true" };
  await amServer({ seed, env }, async ({ srv, pfade, sende, starteGespraech }) => {
    const antwort = await starteGespraech(call, call.to);
    assert.deepEqual(await antwort.json(), { error: "kein_laufender_anruf" });
    assert.equal(antwort.status, HTTP_NOT_FOUND);
    await srv.warteBis(t, () => new RegExp(`abgelehnt grund=eroeffnung [^\n]*call=${call.id}`).test(srv.stdout));
    const rueckfall = await sende(`/voice/el-rueckfall?callId=${call.id}&quelle=dial_ende`, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: call.twilioSid }).toString(),
    });
    const xml = (await rueckfall.text()).replaceAll("&apos;", "'");
    assert.equal(rueckfall.status, HTTP_OK);
    assert.ok(xml.includes(">Hier ist der KI-Assistent von Jonas Beispiel. Es ist ein technischer Fehler aufgetreten"), xml);
    assert.ok(!xml.includes("]"), xml);
    assert.deepEqual(pfade.filter(istTts), []);
  });
});
