import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import VORLAGE from "../../elevenlabs/agent_configs/outbound-agent.template.json" with { type: "json" };
import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import * as agentStimme from "../../src/conversation/agent-stimme.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { localeFor } from "../../src/i18n/locales.ts";
import { toolErrorText } from "../../src/mcp-tools.js";
import {
  elInboundInitSpawnEnv,
  isoVor,
  spawnSeedWartenderElCall,
} from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteSchaltbarenAnbieter, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  begruessungszeile,
  seedCall,
  seedState,
} from "../helpers.js";
import { starteHermesAufPgliteMitBudgets } from "./hilfe-7257-budget-saat.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const ZEITGRENZE_MS = 120_000;
const AUDIO_BYTES = 200_000;
const KENNUNG = "klammer6184";
const AGENT_ID = "agent_klammer6184";
const GRUND = "klammer_im_sprechtext";
const TTS_PFAD = "/v1/text-to-speech/";
const WAHL_PFAD = "/v2/calls";
const KNAPPE_DECKE_CENTS = 1;
const ANRUFE_JE_STUNDE = 100;
const TARIFE = Object.freeze({
  VOICE_TARIFF_DEFAULT_CENTS: "30",
  VOICE_TARIFF_DOMESTIC_CENTS: "30",
});
const TOKEN_BREITE = 32;
const ANNAHME_VOR_S = 2;
const NAME_SAUBER = "Jonas Beispiel";
const NAME_MIT_KLAMMER = "Jonas [calm] Beispiel";
const VORNAME_MIT_KLAMMER = "[calm]Jonas";
const ZEILE_MIT_KLAMMER = "Ich rufe an [calm] wegen eines Termins.";
const INIT_PFAD = "/webhooks/elevenlabs/init";

const ABLEHNUNG = Object.freeze({
  de: "Der hinterlegte Name enthaelt eckige Klammern, die nicht gesprochen werden koennen. Es wurde nicht gewaehlt, es entstehen keine Kosten.",
  en: "The stored name contains square brackets, which cannot be spoken. No call was dialled and you will not be charged.",
  fr: "Le nom enregistré contient des crochets, qui ne peuvent pas être prononcés. Aucun numéro n'a été composé et aucun frais ne sera facturé.",
});

const WERKZEUG_TEXT = Object.freeze({
  de: "Der Name dieses Hermes-Kontos enthaelt eckige Klammern, die nicht gesprochen werden koennen (klammer_im_sprechtext). Es wurde kein Anruf gestartet. Bitte den Namen im Hermes-Dashboard anpassen.",
  en: "The name on this Hermes account contains square brackets, which cannot be spoken (klammer_im_sprechtext). No call was started. Please change the name in the Hermes dashboard.",
  fr: "Le nom de ce compte Hermes contient des crochets, qui ne peuvent pas être prononcés (klammer_im_sprechtext). Aucun appel n'a été lancé. Veuillez modifier le nom dans le tableau de bord Hermes.",
});

const FEHLERSATZ = Object.freeze({
  de: "Hier ist der KI-Assistent von Jonas Beispiel. Es ist ein technischer Fehler aufgetreten",
  en: "This is Jonas Beispiel's AI assistant. A technical error has occurred",
});

const mandant = (id, felder) => ({
  id,
  status: "active",
  kycLevel: "card",
  ownerName: NAME_SAUBER,
  firstName: "Jonas",
  country: "DE",
  ...felder,
});

const WAHL_MANDANTEN = Object.freeze([
  mandant("t_name", { ownerName: NAME_MIT_KLAMMER }),
  mandant("t_vorname", { firstName: VORNAME_MIT_KLAMMER }),
  mandant("t_french", { ownerName: NAME_MIT_KLAMMER }),
  mandant("t_fremdsprache", { firstName: VORNAME_MIT_KLAMMER }),
  mandant("t_sauber", {}),
]);

const absender = (index) => `+49151124618${String(index).padStart(2, "0")}`;
const ziel = (index) => `+49151124619${String(index).padStart(2, "0")}`;

function wahlSeed() {
  return {
    ...seedState({
      tenants: WAHL_MANDANTEN.map((eintrag) => ({ ...eintrag })),
      numbers: WAHL_MANDANTEN.map(({ id }, index) =>
        vorspannSeedNummer({ tenantId: id, nummer: absender(index) }),
      ),
      profiles: Object.fromEntries(
        WAHL_MANDANTEN.map(({ id }) => [id, { maxCallsPerHour: ANRUFE_JE_STUNDE }]),
      ),
    }),
    tenantBudgets: [
      { tenantId: "t_name", budgetCents: KNAPPE_DECKE_CENTS, hardCapCents: KNAPPE_DECKE_CENTS },
    ],
  };
}

const istAnrufAnfrage = (pfad) => pfad.startsWith(TTS_PFAD) || pfad === WAHL_PFAD;

function anbieterMitProtokoll(anfragen) {
  return (anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      anfragen.push(anfrage.url);
      const istTts = anfrage.url.startsWith(TTS_PFAD);
      antwort.writeHead(HTTP_OK, { "content-type": istTts ? "audio/mpeg" : "application/json" });
      antwort.end(
        istTts
          ? Buffer.alloc(AUDIO_BYTES, 1)
          : JSON.stringify({ data: { call_control_id: "cc_klammer", result: "ok" } }),
      );
    });
  };
}

async function mitServer({ env, seed }, lauf) {
  const anfragen = [];
  const anbieter = await starteSchaltbarenAnbieter(
    anbieterMitProtokoll(anfragen),
    KENNUNG,
    WAHL_MANDANTEN.map(({ id }) => id),
  );
  const srv = await starteHermesAufPgliteMitBudgets({ env: { ...anbieter.env, ...env(anbieter.env) }, seed });
  try {
    await lauf({ srv, anfragen });
  } finally {
    await srv.stop();
    await anbieter.close();
  }
}

const postJson = (srv, pfad, { headers = {}, body }) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

async function legeAnruf(srv, tenantId, zusatz = {}) {
  const index = WAHL_MANDANTEN.findIndex(({ id }) => id === tenantId);
  const antwort = await postJson(srv, "/api/calls", {
    headers: { "x-internal-tenant": tenantId },
    body: { to: ziel(index), objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag(zusatz.objective ?? "Termin am Donnerstag vereinbaren", zusatz.language), ...zusatz },
  });
  return { status: antwort.status, body: await antwort.json(), to: ziel(index) };
}

test("ausgehend: Klammer im Namen wird vor Budget-Reservierung und Anbieteraufruf mit klammer_im_sprechtext abgelehnt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({ env: () => TARIFE, seed: wahlSeed() }, async ({ srv, anfragen }) => {
    for (const [tenantId, sprache] of [
      ["t_name", "de"],
      ["t_vorname", "en"],
      ["t_french", "fr"],
    ]) {
      const abgelehnt = await legeAnruf(srv, tenantId, { language: sprache });
      assert.deepEqual(abgelehnt.body, { error: ABLEHNUNG[sprache], reason: GRUND }, tenantId);
      assert.equal(abgelehnt.status, HTTP_BAD_REQUEST, tenantId);
      await srv.warteBis(t, () => new RegExp(`place_call_denied [^\n]*grund=${GRUND} tenant=${tenantId}\n`).test(srv.stdout));
    }
    assert.deepEqual(anfragen.filter(istAnrufAnfrage), []);
    assert.deepEqual((await srv.leseSpeicher()).calls, []);

    const fremdsprache = await legeAnruf(srv, "t_fremdsprache", { language: "ar" });
    assert.equal(fremdsprache.status, HTTP_OK, JSON.stringify(fremdsprache.body));
    const sauber = await legeAnruf(srv, "t_sauber");
    assert.equal(sauber.status, HTTP_OK, JSON.stringify(sauber.body));
    assert.ok(anfragen.includes(WAHL_PFAD), anfragen.join(","));
  });
});

test("ausgehend: das Werkzeug nennt dem Aufrufer klammer_im_sprechtext in seiner Sprache", () => {
  for (const [sprache, text] of Object.entries(WERKZEUG_TEXT))
    assert.equal(toolErrorText({ reason: GRUND }, localeFor(sprache).mcp), text, sprache);
});

const token = (nummer) => String(nummer).padStart(TOKEN_BREITE, "0");

const ausgehenderAnruf = (nummer, tenantId, extra = {}) =>
  seedCall({
    id: `call_klammer_${nummer}`,
    tenantId,
    answeredAt: isoVor(ANNAHME_VOR_S),
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: token(nummer),
    ...begruessungszeile(satzAusAuftrag(seedCall().goal)),
    ...extra,
  });

async function init(srv, call, calledNumber) {
  const antwort = await postJson(srv, INIT_PFAD, {
    headers: { "x-hermes-init-token": EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: {
      agent_id: AGENT_ID,
      conversation_id: `conv_${call.id}`,
      called_number: calledNumber,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: call.streamToken },
    },
  });
  return { status: antwort.status, body: await antwort.json() };
}

const INIT_FAELLE = Object.freeze({
  mailbox: ausgehenderAnruf(1, "t_name", { calleeIsOwner: true }),
  eroeffnung: ausgehenderAnruf(2, "t_vorname"),
  anlasszeile: ausgehenderAnruf(3, "t_sauber", {
    openingLine: ZEILE_MIT_KLAMMER,
    openingLineSha256: createHash("sha256").update(ZEILE_MIT_KLAMMER, "utf8").digest("hex"),
  }),
});

test("ausgehend: der Init-Webhook gibt keine Klammer in Eroeffnung, Anlasszeile oder Mailbox-Nachricht an den Anbieter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sauber = ausgehenderAnruf(4, "t_sauber");
  const seed = { ...wahlSeed(), calls: [...Object.values(INIT_FAELLE), sauber] };
  await mitServer({ env: () => elInboundInitSpawnEnv(AGENT_ID), seed }, async ({ srv }) => {
    for (const [fall, call] of Object.entries(INIT_FAELLE)) {
      const antwort = await init(srv, call, call.from);
      assert.deepEqual(antwort.body, { error: "intern" }, fall);
      assert.equal(antwort.status, HTTP_SERVER_ERROR, fall);
      await srv.warteBis(t, () => new RegExp(`antwort call=${call.id} status=${HTTP_SERVER_ERROR}`).test(srv.stdout));
      assert.ok(!srv.stdout.includes(`gebunden call=${call.id}`), fall);
    }
    assert.equal(
      srv.stdout.split(`[el-init] fehler: ${GRUND}`).length - 1,
      Object.keys(INIT_FAELLE).length,
      srv.stdout,
    );
    const ok = await init(srv, sauber, sauber.from);
    assert.equal(ok.status, HTTP_OK, JSON.stringify(ok.body));
  });
});

const eingehenderAnruf = (nummer, language) => {
  const [call] = spawnSeedWartenderElCall({
    callId: `call_klammer_in_${language}`,
    bindungsToken: token(nummer),
    answeredVorS: ANNAHME_VOR_S,
  }).calls;
  return { ...call, language };
};

async function rueckfall(srv, call) {
  const antwort = await abrufMitFrist(
    `${srv.localUrl}/voice/el-rueckfall?callId=${call.id}&quelle=dial_ende`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: call.twilioSid }).toString(),
    },
  );
  return { status: antwort.status, xml: (await antwort.text()).replaceAll("&apos;", "'") };
}

test("eingehend: Klammer in der Begruessung bricht den Webhook nicht ab, es spricht der technische Abbruchsatz mit KI-Kennzeichnung zuerst", { timeout: ZEITGRENZE_MS }, async (t) => {
  const calls = [eingehenderAnruf(5, "de"), eingehenderAnruf(6, "en")];
  const seed = {
    ...seedState({
      tenants: [{ id: "owner", status: "active", ownerName: NAME_MIT_KLAMMER, firstName: "Jonas" }],
    }),
    calls,
  };
  const env = (anbieterEnv) => ({
    ...elInboundInitSpawnEnv(AGENT_ID),
    ELEVENLABS_PLAY_TTS_ENABLED: "true",
    ELEVENLABS_API_KEY: anbieterEnv.ELEVENLABS_API_KEY,
  });
  await mitServer({ env, seed }, async ({ srv, anfragen }) => {
    for (const call of calls) {
      const antwort = await init(srv, call, call.to);
      assert.deepEqual(antwort.body, { error: "kein_laufender_anruf" }, call.language);
      assert.equal(antwort.status, HTTP_NOT_FOUND, call.language);
      await srv.warteBis(t, () => new RegExp(`abgelehnt grund=eroeffnung [^\n]*call=${call.id}`).test(srv.stdout));
      const satz = await rueckfall(srv, call);
      assert.equal(satz.status, HTTP_OK);
      assert.ok(satz.xml.includes(`>${FEHLERSATZ[call.language]}`), satz.xml);
      assert.ok(!satz.xml.includes("[calm]"), satz.xml);
    }
    assert.deepEqual(
      anfragen.filter((pfad) => pfad.startsWith(TTS_PFAD)),
      [],
    );
  });
});

test("Anrufstart prueft gegen das TTS-Modell aus der Agent-Vorlage", () => {
  const { tts } = VORLAGE.agent.conversation_config;
  assert.equal(agentStimme.agentTtsModell(), tts.model_id);
});
