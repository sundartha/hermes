import assert from "node:assert/strict";

import { ANRUF_BEGINN_FRIST_MS } from "../../src/begriffe/anrufe.ts";
import { serverUhrVersatzMs } from "../helpers/server-uhr.mjs";
import { warteAuf } from "./instanz-ausgabe.js";
import { kontingentSaat } from "./kontingent-saat.js";

const SCHALTER = ["ELEVENLABS_OUTBOUND_ENABLED", "ELEVENLABS_OUTBOUND_UEBER_TELNYX", "ELEVENLABS_OUTBOUND_VORSPANN"];
const SIGNATUR = ["SKIP_TWILIO_SIGNATURE_CHECK", "TELNYX_PUBLIC_KEY", "PUBLIC_URL"];
const EIGENE_WEGE = ["ELEVENLABS_API_BASE", "TELNYX_API_BASE", "FAKE_ORIGINATE_ELEVENLABS"];
const KENNUNG = "fahrzeug";
const AUDIO_TYP = "audio/mpeg";

export function vorspannDiAttrappe() {
  const gewaehlt = [];
  return {
    erzeugeVorspann: async () => ({ text: "Vorspann-Attrappe", audio: { bytes: Buffer.alloc(1, 1), contentType: AUDIO_TYP } }),
    vorspannAblauf: {
      pruefe: async () => ({ grund: null }),
      waehle: async ({ call }) => {
        gewaehlt.push(call.id);
        return { callControlId: `cc_callee_${call.id}` };
      },
      behandle: async () => {},
      gesagterText: () => undefined,
    },
    beschaffeAbsender: async () => ({}),
    gewaehlt,
  };
}

export function vorspannSeedNummer({
  tenantId,
  nummer,
  id = `num_${tenantId}`,
  registrierung = `phnum_${tenantId}`,
  anbieter = "telnyx",
}) {
  return {
    id,
    e164: nummer,
    tenantId,
    provider: anbieter,
    status: "active",
    providerNumberId: null,
    providerAgentPhoneNumberId: registrierung,
  };
}

const schaltetVorspannEin = (env) => env.ELEVENLABS_OUTBOUND_VORSPANN === "true";
const hatEigenenWeg = (env) => EIGENE_WEGE.some((schluessel) => schluessel in env);

export async function vorspannFuerStart(env) {
  if (!schaltetVorspannEin(env) || hatEigenenWeg(env)) return { env, close: async () => {} };
  const { starteAttrappe, vorspannUmgebung, makeTelnyxSigner } = await import("../anrufe/el-bein-attrappe.js");
  const attrappe = await starteAttrappe();
  const vollstaendig = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "", kennung: KENNUNG });
  const ausgenommen = new Set([...SCHALTER, ...SIGNATUR]);
  const ergaenzung = Object.fromEntries(Object.entries(vollstaendig).filter(([schluessel]) => !ausgenommen.has(schluessel)));
  return { env: { ...ergaenzung, ...env }, attrappe, close: () => attrappe.close() };
}

const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const HTTP_OK = 200;
let ereignisZaehler = 0;

const ANRUFZEILE_SQL = "SELECT status, answered_at, failure_reason, stream_token, from_e164 FROM call WHERE id = $1";

const angenommeneAnrufzeile = (srv, callId, testSignal) => {
  const bisAngenommen = (signal) =>
    srv.warteBis({ signal }, async () => {
      const {
        rows: [zeile],
      } = await srv.sql(ANRUFZEILE_SQL, [callId]);
      if (zeile?.answered_at) return zeile;
      if (zeile) assert.equal(zeile.status, "active", `Anruf ${callId} ist beendet, bevor er abgehoben wurde (${zeile.failure_reason ?? "ohne Grund"})`);
      return null;
    });
  return warteAuf(() => `Annahme des Anrufs ${callId}`, bisAngenommen, testSignal);
};

export async function meldeEreignis(srv, callId, { typ, bein, status, angaben = {} }) {
  const { abrufMitFrist } = await import("./antwortfrist.mjs");
  const { meldePfad } = await import("../anrufe/el-bein-attrappe.js");
  const ereignis = { data: { id: `evt-fahrzeug-${(ereignisZaehler += 1)}`, event_type: typ, payload: { call_control_id: bein, ...(status && { status }), ...angaben } } };
  const antwort = await abrufMitFrist(`${srv.localUrl}${meldePfad(callId, bein)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ereignis),
  });
  assert.equal(antwort.status, HTTP_OK);
}

export async function angerufenerHebtAb(srv, callId, signal) {
  const { calleeVon } = await import("../anrufe/el-bein-attrappe.js");
  await meldeEreignis(srv, callId, { typ: "call.answered", bein: calleeVon(callId) });
  return angenommeneAnrufzeile(srv, callId, signal);
}

const VERBINDUNG_SQL = "SELECT status, failure_reason, el_call_control_id, bridged_at FROM call WHERE id = $1";

const verbindungsSchritt = (srv, callId, { spalte, signal: testSignal }) => {
  const bisGesetzt = (signal) =>
    srv.warteBis({ signal }, async () => {
      const {
        rows: [zeile],
      } = await srv.sql(VERBINDUNG_SQL, [callId]);
      if (zeile[spalte]) return true;
      assert.equal(zeile.status, "active", `Anruf ${callId} ist beendet, bevor das Gespraech verbunden war (${zeile.failure_reason ?? "ohne Grund"})`);
      return false;
    });
  return warteAuf(() => `${spalte} des Anrufs ${callId}`, bisGesetzt, testSignal);
};

export const elGewaehlt = (srv, callId, signal) => verbindungsSchritt(srv, callId, { spalte: "el_call_control_id", signal });

export async function abhebenBisElGewaehlt(srv, callId, signal) {
  await angerufenerHebtAb(srv, callId, signal);
  await elGewaehlt(srv, callId, signal);
}

export async function gespraechVerbinden(srv, callId, signal) {
  const { calleeVon, elVon } = await import("../anrufe/el-bein-attrappe.js");
  await abhebenBisElGewaehlt(srv, callId, signal);
  await meldeEreignis(srv, callId, { typ: "call.playback.ended", bein: calleeVon(callId), status: "completed" });
  await meldeEreignis(srv, callId, { typ: "call.answered", bein: elVon(callId) });
  await verbindungsSchritt(srv, callId, { spalte: "bridged_at", signal });
}

export async function initInhaltFuer(srv, { callId, agentId = `agent_${KENNUNG}`, signal }) {
  const { EL_INBOUND_ACCESS_BOOT_ENV } = await import("../helpers.js");
  const { initBindungsKoerper } = await import("../_iel-inbound-harness.js");
  const { abrufMitFrist } = await import("./antwortfrist.mjs");
  const { stream_token: streamToken, from_e164: from } = await angerufenerHebtAb(srv, callId, signal);
  const koerper = { ...initBindungsKoerper({ bindung: streamToken, agentId, conversationId: `conv_${callId}` }), called_number: from };
  const antwort = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(koerper),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text);
}

export const vorspannMandantenUmgebung = (tenantIds) => ({
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: tenantIds.join(","),
});

const GENUG_ELEVENLABS_PLAETZE = "100";
const ERSTE_MANDANTENNUMMER = 12_025_553_000;

export function vorspannMandanten({ kennung, anzahl, angaben = {} }) {
  const ids = Array.from({ length: anzahl }, (_, index) => `t_${kennung}_${index}`);
  const nummerVon = (index) => `+${ERSTE_MANDANTENNUMMER + index}`;
  let vergeben = 0;
  return {
    env: { ...vorspannMandantenUmgebung(ids), ELEVENLABS_PLAETZE: GENUG_ELEVENLABS_PLAETZE },
    saat: {
      tenants: ids.map((id) => ({ id, status: "active", kycLevel: "card", ...kontingentSaat(), ...angaben })),
      numbers: ids.map((tenantId, index) => vorspannSeedNummer({ tenantId, nummer: nummerVon(index) })),
      profiles: Object.fromEntries(ids.map((id) => [id, { maxCallsPerHour: null }])),
    },
    naechster: () => {
      assert.ok(vergeben < anzahl, `Nur ${anzahl} Mandanten angelegt: anzahl in vorspannMandanten erhoehen`);
      const id = ids[vergeben];
      const e164 = nummerVon(vergeben);
      vergeben += 1;
      return { id, e164, kopf: { "X-Internal-Tenant": id } };
    },
  };
}

export function pruefeUhrVorAnrufstart(srv) {
  const versatzMs = serverUhrVersatzMs(srv);
  assert.ok(
    versatzMs < ANRUF_BEGINN_FRIST_MS,
    `Die Testuhr dieses Hermes geht ${versatzMs} ms vor. Ab ${ANRUF_BEGINN_FRIST_MS} ms gilt jeder neue Anruf sofort als nicht begonnen: weniger Spruenge je Hermes oder den Fall ans Ende stellen`,
  );
}

const SIP_LAENGE = 32;

export const vorspannKonfig = (tenantIds, ausgehend = {}) => ({
  elevenLabsOutbound: { ...ausgehend, ueberTelnyx: true, vorspann: true },
  elevenLabsInbound: {
    scope: "allowlist",
    tenantIds,
    sipUser: "fahrzeug-sip",
    sipPassword: "p".repeat(SIP_LAENGE),
    initWebhookToken: "t".repeat(SIP_LAENGE),
  },
  telnyxCallControlAppId: "cc-app-fahrzeug",
});

export async function beinLegtAuf(srv, callId, { vomElBein = false, angaben } = {}) {
  const { calleeVon, elVon } = await import("../anrufe/el-bein-attrappe.js");
  await meldeEreignis(srv, callId, { typ: "call.hangup", bein: (vomElBein ? elVon : calleeVon)(callId), angaben });
}

const TTS_PFAD = "/v1/text-to-speech/";
const WAHL_PFAD = "/v2/calls";
const AUDIO_BYTES = 200_000;
const ABGELEHNT_KOERPER = JSON.stringify({ errors: [{ code: "10000", title: "abgelehnt" }] });

export async function starteAblehnendeAttrappe(status, kennung, tenantIds) {
  const { makeTelnyxSigner, vorspannUmgebung } = await import("../anrufe/el-bein-attrappe.js");
  const { starteAttrappe } = await import("../anrufe/attrappen-server.js");
  const attrappe = await starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      const istTts = anfrage.url.startsWith(TTS_PFAD);
      antwort.writeHead(istTts ? HTTP_OK : status, { "content-type": istTts ? AUDIO_TYP : "application/json" });
      antwort.end(istTts ? Buffer.alloc(AUDIO_BYTES, 1) : ABGELEHNT_KOERPER);
    });
  });
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung }),
    ...vorspannMandantenUmgebung(tenantIds),
  };
  return { env, close: attrappe.close };
}

async function starteVorspannAnbieter(behandeln, kennung, tenantIds) {
  const { makeTelnyxSigner, vorspannUmgebung } = await import("../anrufe/el-bein-attrappe.js");
  const { starteAttrappe } = await import("../anrufe/attrappen-server.js");
  const attrappe = await starteAttrappe(behandeln);
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung }),
    ...vorspannMandantenUmgebung(tenantIds),
  };
  return { env, close: attrappe.close };
}

export async function starteAbbrechendeAttrappe(kennung, tenantIds) {
  const waehlaufrufe = [];
  const behandeln = (anfrage, antwort) => {
    let roh = "";
    anfrage.on("data", (teil) => (roh += teil));
    anfrage.on("end", () => {
      if (anfrage.url === WAHL_PFAD) waehlaufrufe.push(JSON.parse(roh));
      if (!anfrage.url.startsWith(TTS_PFAD)) return antwort.destroy();
      antwort.writeHead(HTTP_OK, { "content-type": AUDIO_TYP });
      antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
    });
  };
  return { ...(await starteVorspannAnbieter(behandeln, kennung, tenantIds)), waehlaufrufe };
}

export async function starteErfolgreicheAttrappe(kennung, tenantIds) {
  const { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } = await import("../anrufe/el-bein-attrappe.js");
  const attrappe = await starteAttrappe();
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung }),
    ...vorspannMandantenUmgebung(tenantIds),
  };
  return { env, attrappe, close: attrappe.close };
}

export async function starteSchaltbarenAnbieter(behandeln, kennung, tenantIds) {
  const { makeTelnyxSigner, vorspannUmgebung } = await import("../anrufe/el-bein-attrappe.js");
  const { starteAttrappe } = await import("../anrufe/attrappen-server.js");
  const attrappe = await starteAttrappe(behandeln);
  const vollstaendig = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "", kennung });
  const ausgenommen = new Set(SIGNATUR);
  const ohneSignatur = Object.fromEntries(Object.entries(vollstaendig).filter(([schluessel]) => !ausgenommen.has(schluessel)));
  return { env: { ...ohneSignatur, ...vorspannMandantenUmgebung(tenantIds) }, close: attrappe.close };
}
