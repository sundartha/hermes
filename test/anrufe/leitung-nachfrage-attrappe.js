import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteAttrappe } from "./attrappen-server.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_NICHT_VERARBEITBAR = 422;
const AUDIO_BYTES = 200_000;
const WAHL_PFAD = "/v2/calls";
const LEITUNG_PFAD = /^\/v2\/calls\/([^/?]+)$/;
const AUFLEGEN_PFAD = /^\/v2\/calls\/([^/?]+)\/actions\/hangup$/;
const TEXML_PFAD = /^\/v2\/texml\/Accounts\/acct_[^/]+\/Calls\/([^/?]+)$/;
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const GESPRAECHSLISTE_PFAD = "/v1/convai/conversations?";

const leitungsdaten = (felder) => ({ status: HTTP_OK, rumpf: JSON.stringify({ data: { record_type: "call", ...felder } }) });

export const LEBT = Object.freeze(leitungsdaten({ is_alive: true }));
export const BEENDET_OHNE_ZEIT = Object.freeze(leitungsdaten({ is_alive: false }));
export const OHNE_ANGABE = Object.freeze(leitungsdaten({}));
export const beendetUm = (endeUm) => leitungsdaten({ is_alive: false, end_time: endeUm });
export const lebtLaut = (wert) => leitungsdaten({ is_alive: wert });
export const fehler = (status, code = "10000") => ({ status, rumpf: JSON.stringify({ errors: [{ code, title: "Fehler" }] }) });
export const unbekannt = (code) => fehler(HTTP_NICHT_VERARBEITBAR, code);
export const KEIN_JSON = Object.freeze({ status: HTTP_OK, rumpf: "<html>Wartung</html>" });
export const KEINE_ANTWORT = Object.freeze({ haelt: true });

const texmlDaten = (felder) => ({ status: HTTP_OK, rumpf: JSON.stringify({ account_sid: "acct", ...felder }) });
const texmlZeit = (iso) => new Date(iso).toUTCString().replace("GMT", "+0000");

export const texmlStatus = (status) => texmlDaten({ status });
export const texmlBeendet = (status, endeUm) => texmlDaten({ status, end_time: texmlZeit(endeUm) });
export const texmlMitEndezeitText = (status, text) => texmlDaten({ status, end_time: text });
export const TEXML_OHNE_STATUS = Object.freeze(texmlDaten({}));
export const TEXML_UNBEKANNT = Object.freeze({ status: HTTP_NICHT_GEFUNDEN, rumpf: JSON.stringify({ errors: [{ detail: "Resource not found" }] }) });

export const sidVon = (callId) => `v3:${callId}`;
export const gespraechVon = (callId) => `conv_${callId}`;
export const calleeVon = (callId) => `cc_callee_${callId}`;
export const elVon = (callId) => `cc_el_${callId}`;

async function leseRumpf(anfrage) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
}

function sende(antwort, { status, rumpf }) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(rumpf);
}

const json = (inhalt) => ({ status: HTTP_OK, rumpf: JSON.stringify(inhalt) });

function gespraechAus(pfad) {
  const [kennung] = pfad.slice(GESPRAECH_PFAD.length).split("?");
  return decodeURIComponent(kennung);
}

export function gewaehlteLeitung(rumpf) {
  const befehl = JSON.parse(rumpf).command_id;
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  return befehl.endsWith("-el") ? elVon(callId) : calleeVon(callId);
}

export async function starteTelnyxUndElevenLabs({ gespraech = () => ({ status: "processing" }), gespraechsliste = async () => [] } = {}) {
  const stand = { sonst: OHNE_ANGABE, leitungen: new Map(), auflegeAntworten: new Map(), abfragen: [], auflegen: [], umgeleitet: [], gewaehlt: [], gehalten: [] };

  function beantworteAbfrage(antwort, leitung) {
    const naechste = stand.leitungen.get(leitung) ?? stand.sonst;
    stand.abfragen.push(leitung);
    if (naechste.haelt) {
      stand.gehalten.push({ antwort, leitung });
      attrappe.ereignisse.emit("aenderung", "gehalten");
      return;
    }
    sende(antwort, naechste);
  }

  function beantworteAuflegen(antwort, leitung) {
    stand.auflegen.push(leitung);
    const abfrage = stand.leitungen.get(leitung);
    const kenntLeitungNicht = [HTTP_NICHT_VERARBEITBAR, HTTP_NICHT_GEFUNDEN].includes(abfrage?.status);
    sende(antwort, stand.auflegeAntworten.get(leitung) ?? (kenntLeitungNicht ? abfrage : json({ data: { result: "ok" } })));
  }

  function beantworteTexml(antwort, leitung, { methode, rumpf }) {
    if (methode === "GET") return beantworteAbfrage(antwort, leitung);
    if (!new URLSearchParams(rumpf).has("Url")) return beantworteAuflegen(antwort, leitung);
    stand.umgeleitet.push(leitung);
    return sende(antwort, json({ status: "in-progress" }));
  }

  async function beantworte(anfrage, antwort) {
    const rumpf = await leseRumpf(anfrage);
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
    }
    const abgefragt = anfrage.method === "GET" && LEITUNG_PFAD.exec(anfrage.url);
    if (abgefragt) return beantworteAbfrage(antwort, decodeURIComponent(abgefragt[1]));
    const texml = TEXML_PFAD.exec(anfrage.url);
    if (texml) return beantworteTexml(antwort, decodeURIComponent(texml[1]), { methode: anfrage.method, rumpf });
    const aufgelegt = AUFLEGEN_PFAD.exec(anfrage.url);
    if (aufgelegt) return beantworteAuflegen(antwort, decodeURIComponent(aufgelegt[1]));
    if (anfrage.url === WAHL_PFAD) {
      stand.gewaehlt.push(gewaehlteLeitung(rumpf));
      return sende(antwort, json({ data: { call_control_id: gewaehlteLeitung(rumpf) } }));
    }
    if (anfrage.url.startsWith(GESPRAECH_PFAD)) return sende(antwort, json(await gespraech(stand, gespraechAus(anfrage.url))));
    if (anfrage.url.startsWith(GESPRAECHSLISTE_PFAD)) {
      const kennungen = await gespraechsliste();
      return sende(antwort, json({ conversations: kennungen.map((kennung) => ({ conversation_id: kennung })), has_more: false }));
    }
    return sende(antwort, json({ data: { result: "ok" } }));
  }

  const attrappe = await starteAttrappe(beantworte);
  return {
    url: attrappe.url,
    ereignisse: attrappe.ereignisse,
    close: attrappe.close,
    antworte: (leitung, wie) => stand.leitungen.set(leitung, wie),
    antworteAufAuflegen: (leitung, wie) => stand.auflegeAntworten.set(leitung, wie),
    antworteSonst: (wie) => {
      stand.sonst = wie;
    },
    abfragen: () => stand.abfragen,
    gefragt: (leitung) => stand.abfragen.filter((eintrag) => eintrag === leitung).length,
    aufgelegt: (leitung) => stand.auflegen.filter((eintrag) => eintrag === leitung).length,
    alleAufgelegten: () => stand.auflegen,
    umgeleitet: (leitung) => stand.umgeleitet.filter((eintrag) => eintrag === leitung).length,
    gewaehlt: (leitung) => stand.gewaehlt.includes(leitung),
    offen: () => stand.gehalten.map(({ leitung }) => leitung),
    gibFrei: (wie) => {
      for (const { antwort } of stand.gehalten.splice(0)) sende(antwort, wie);
    },
  };
}

export function nachfrageUmgebung({ attrappe, signer, kennung, taktMs }) {
  return {
    ...elInboundInitSpawnEnv(`agent_${kennung}`),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: `cc_app_${kennung}`,
    ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
    ELEVENLABS_API_BASE: attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: `phnum_${kennung}`,
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: `conn_${kennung}`,
    TELNYX_ACCOUNT_SID: `acct_${kennung}`,
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    FRISTEN_TAKT_MS: String(taktMs),
  };
}

export const VERBUNDEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile, from_e164, to_e164, goal, language,
    call_control_id, el_call_control_id, started_at, answered_at, bridged_at, max_duration_s)
  SELECT a.id, a.tenant_id, 'token-' || a.id, 'outbound', 'active', 'telnyx', 'telnyx_outbound_el_convai', '+15005550006', '+4915112345678', 'Testziel', 'de',
    'cc_callee_' || a.id, 'cc_el_' || a.id, a.begonnen, a.abgehoben, a.verbunden::timestamptz, a.dauer
  FROM jsonb_to_recordset($1::jsonb) AS a(id text, tenant_id text, begonnen text, abgehoben text, verbunden text, dauer int)`;

export const VORSPANN_ZUSTAND_SQL = `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at, callee_id, stand, aufgelegt, abgehoben)
  VALUES ($1, $2, 'vorspann-' || $1, 'Guten Tag', now() + interval '1 hour', 'cc_callee_' || $1, '{}'::jsonb, '[]'::jsonb, true)`;

export const EINGEHEND_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile, from_e164, to_e164, language,
    twilio_sid, elevenlabs_conversation_id, started_at, answered_at, max_duration_s)
  SELECT a.id, a.tenant_id, 'token-' || a.id, 'inbound', 'active', 'telnyx', 'telnyx_inbound_el_convai', '+4915112345678', '+15005550006', 'de',
    'v3:' || a.id, a.gespraech, a.begonnen, a.abgehoben, a.dauer
  FROM jsonb_to_recordset($1::jsonb) AS a(id text, tenant_id text, gespraech text, begonnen text, abgehoben text, dauer int)`;

export const WARTEZEIT_VERGEHT_SQL = `UPDATE leitung_auflegen SET faellig_um = faellig_um - $2::int * interval '1 millisecond',
  lease_bis = lease_bis - $2::int * interval '1 millisecond' WHERE call_id = $1`;

export const ENDE_SQL = `SELECT c.status, c.failure_reason, c.answered_at, c.ended_at, c.bridged_at, c.call_control_id, c.el_call_control_id,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS minuten,
    (SELECT count(*)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS buchungen
  FROM call c WHERE c.id = $1`;
