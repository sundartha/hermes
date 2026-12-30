import { calleeVon, EINGEHEND_SQL, elVon, gewaehlteLeitung, nachfrageUmgebung, sidVon, VERBUNDEN_SQL } from "./leitung-nachfrage-attrappe.js";
import { starteAttrappe } from "./attrappen-server.js";
import { ZEILE_ANLEGEN_SQL } from "./transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { toolUse } from "../anthropic-sse-fixtures.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_SERVERFEHLER = 500;
const HTTP_NOCH_EINMAL = 503;
const MS_JE_S = 1_000;
const ANSAGE_BYTES = 200_000;
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const VORSPANN_PFAD = "/v1/text-to-speech/";
const WAHL_PFAD = "/v2/calls";
const AUFLEGEN_PFAD = /^\/v2\/calls\/([^/?]+)\/actions\/hangup$/;
const HOECHSTDAUER_S = 3_600;
const ABGEHOBEN_VOR_MS = 60_000;
const VERBUNDEN_VOR_MS = 55_000;
const EINGEHEND_ABGEHOBEN_VOR_MS = 90_000;

export const ZUSAMMENFASSUNG = "Termin am Dienstag um 14 Uhr vereinbart.";
export const AUFGABE = "Termin am Dienstag in den Kalender eintragen";
export const TEXT_VON_ELEVENLABS = "The assistant hung up right after the greeting.";

export const URTEIL = {
  summary: ZUSAMMENFASSUNG,
  next_steps: [{ who: "customer", what: AUFGABE, until: null }],
  reached: "person",
  counterparty_answer: null,
};

export const begruessung = (callId) => `Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel, Vorgang ${callId}.`;
export const letzteZeile = (callId) => `Dann bis Dienstag um 14 Uhr, auf Wiederhören, Vorgang ${callId}.`;
const gespraechVon = (callId) => `conv_${callId}`;

const gesprochen = (callId) => [
  { role: "agent", message: begruessung(callId) },
  { role: "user", message: "Dienstag um 14 Uhr passt gut." },
  { role: "agent", message: letzteZeile(callId) },
];

const gespraech = (callId, felder) => ({
  status: HTTP_OK,
  rumpf: {
    conversation_id: gespraechVon(callId),
    analysis: null,
    metadata: {
      call_duration_secs: 60,
      cost_fiat: 0.12,
      deletion_settings: { delete_transcript_and_pii: true },
      phone_call: { direction: "outbound", call_id: `sip_${callId}` },
    },
    ...felder,
  },
});

export const LAEUFT_NOCH = (callId) => gespraech(callId, { status: "in-progress", transcript: gesprochen(callId).slice(0, 1) });
export const FERTIG = (callId) => gespraech(callId, { status: "done", transcript: gesprochen(callId), analysis: { transcript_summary: TEXT_VON_ELEVENLABS } });
export const OHNE_GESPROCHENE_ZEILE = (callId) => gespraech(callId, { status: "done", transcript: [], analysis: { transcript_summary: TEXT_VON_ELEVENLABS } });
export const NUR_AGENT = (callId) => gespraech(callId, { status: "done", transcript: gesprochen(callId).filter(({ role }) => role === "agent"), analysis: { transcript_summary: TEXT_VON_ELEVENLABS } });
export const NUR_EINE_ZEILE = (callId) => gespraech(callId, { status: "done", transcript: [{ role: "user", message: letzteZeile(callId) }], analysis: { transcript_summary: TEXT_VON_ELEVENLABS } });
export const VON_SCHUTZREGEL_BEENDET = (callId) => {
  const { status, rumpf } = FERTIG(callId);
  return { status, rumpf: { ...rumpf, metadata: { ...rumpf.metadata, termination_reason: "Conversation was stopped because the 'Religion and Politics' guardrail was triggered" } } };
};
export const GESCHEITERT = (callId) => gespraech(callId, { status: "failed", transcript: gesprochen(callId).slice(0, 1) });
export const NICHT_MEHR_DA = () => ({ status: HTTP_NICHT_GEFUNDEN, rumpf: { detail: { status: "not_found" } } });

function sende(antwort, { status, rumpf }) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
}

function sendeAnsage(antwort) {
  antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  antwort.end(Buffer.alloc(ANSAGE_BYTES, 1));
}

async function leseRumpf(anfrage) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
}

export async function starteTelnyxUndGespraeche() {
  const antworten = new Map();
  const anfragen = [];
  const auflegebefehle = [];
  let vorspann = null;
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const rumpf = await leseRumpf(anfrage);
    if (anfrage.url === WAHL_PFAD) return sende(antwort, { status: HTTP_OK, rumpf: { data: { call_control_id: gewaehlteLeitung(rumpf) } } });
    if (anfrage.url.startsWith(VORSPANN_PFAD)) return vorspann ? sende(antwort, await vorspann()) : sendeAnsage(antwort);
    if (AUFLEGEN_PFAD.test(anfrage.url)) auflegebefehle.push(decodeURIComponent(AUFLEGEN_PFAD.exec(anfrage.url)[1]));
    if (!anfrage.url.startsWith(GESPRAECH_PFAD)) return sende(antwort, { status: HTTP_OK, rumpf: { data: { result: "ok" } } });
    const [kennung] = anfrage.url.slice(GESPRAECH_PFAD.length).split("?");
    const callId = decodeURIComponent(kennung).replace(/^conv_/, "");
    anfragen.push({ methode: anfrage.method, callId });
    if (anfrage.method === "DELETE") return sende(antwort, { status: HTTP_OK, rumpf: {} });
    return sende(antwort, await (antworten.get(callId) ?? LAEUFT_NOCH)(callId));
  });
  const zaehle = (methode, callId) => anfragen.filter((eintrag) => eintrag.methode === methode && eintrag.callId === callId).length;
  return {
    ...attrappe,
    gespraechIst: (callId, antwort) => antworten.set(callId, antwort),
    vorspannIst: (antwort) => {
      vorspann = antwort;
    },
    aufgelegt: (leitung) => auflegebefehle.filter((eintrag) => eintrag === leitung).length,
    gefragt: (callId) => zaehle("GET", callId),
    geloescht: (callId) => zaehle("DELETE", callId),
  };
}

const UEBERSETZT = "übersetzt: ";
const WERKZEUG_EINGABEN = {
  hintergrund: () => ({ summary: "Termin am Donnerstag vereinbaren." }),
  uebersetzung: (anfrage) => ({ texte: uebersetzungNachSchema(anfrage, JSON.parse(anfrage.messages[0].content), (text) => `${UEBERSETZT}${text}`) }),
};

function modellAntwort(rumpf, text) {
  const anfrage = JSON.parse(rumpf);
  const werkzeugName = anfrage.tool_choice?.name;
  if (!werkzeugName) return { content: [{ type: "text", text }], stop_reason: "end_turn" };
  return { content: [toolUse(werkzeugName, WERKZEUG_EINGABEN[werkzeugName](anfrage))], stop_reason: "tool_use" };
}

export async function starteModell() {
  const gelesen = [];
  const gestoert = new Set();
  const festzuhalten = new Set();
  const wartende = [];
  const eigeneAntworten = new Map();
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const rumpf = await leseRumpf(anfrage);
    gelesen.push(rumpf);
    attrappe.ereignisse.emit("aenderung", "modell");
    if ([...festzuhalten].some((callId) => rumpf.includes(callId))) await new Promise((weiter) => wartende.push(weiter));
    if ([...gestoert].some((callId) => rumpf.includes(callId)))
      return sende(antwort, { status: HTTP_SERVERFEHLER, rumpf: { type: "error", error: { type: "api_error", message: "Modell gestört" } } });
    const eigene = [...eigeneAntworten].find(([callId]) => rumpf.includes(callId));
    return sende(antwort, {
      status: HTTP_OK,
      rumpf: {
        id: "msg_nach_auflegen",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        ...modellAntwort(rumpf, eigene ? eigene[1] : JSON.stringify(URTEIL)),
        stop_sequence: null,
        usage: { input_tokens: 20, output_tokens: 30 },
      },
    });
  });
  const gibFrei = () => {
    for (const weiter of wartende.splice(0)) weiter();
  };
  return {
    ...attrappe,
    close: () => {
      festzuhalten.clear();
      gibFrei();
      return attrappe.close();
    },
    halteFest: (callId) => festzuhalten.add(callId),
    antworteWieder: (callId) => festzuhalten.delete(callId),
    gibFrei,
    aufrufe: (callId) => gelesen.filter((rumpf) => rumpf.includes(callId)),
    antworteMit: (callId, text) => eigeneAntworten.set(callId, text),
    antworteNormal: (callId) => eigeneAntworten.delete(callId),
    stoere: (callId) => gestoert.add(callId),
    behebe: (callId) => gestoert.delete(callId),
  };
}

export const umgebungNachAuflegen = ({ anbieter, modell, signer, taktMs, pollMs }) => ({
  ...nachfrageUmgebung({ attrappe: anbieter, signer, kennung: "nach_auflegen", taktMs }),
  ELEVENLABS_RESULT_POLL_MS: String(pollMs),
  ANTHROPIC_BASE_URL: modell.url,
  LLM_MAX_RETRIES: "0",
  LLM_BREAKER_THRESHOLD: "1000",
});

const GESPRAECH_BINDEN_SQL = "UPDATE call SET elevenlabs_conversation_id = $2 WHERE id = $1";

export async function legeVerbundenenAnrufAn(sql, { callId, tenantId, jetztMs }) {
  const vor = (ms) => new Date(jetztMs - ms).toISOString();
  const anruf = { id: callId, tenant_id: tenantId, begonnen: vor(ABGEHOBEN_VOR_MS), abgehoben: vor(ABGEHOBEN_VOR_MS), verbunden: vor(VERBUNDEN_VOR_MS), dauer: HOECHSTDAUER_S };
  await sql(VERBUNDEN_SQL, [JSON.stringify([anruf])]);
  await sql(GESPRAECH_BINDEN_SQL, [callId, gespraechVon(callId)]);
  await sql(ZEILE_ANLEGEN_SQL, [callId, tenantId, "agent", begruessung(callId), vor(VERBUNDEN_VOR_MS)]);
}

export async function legeEingehendenAnrufAn(sql, { callId, tenantId, jetztMs, mitGespraech = true }) {
  const abgehoben = new Date(jetztMs - EINGEHEND_ABGEHOBEN_VOR_MS).toISOString();
  const anruf = { id: callId, tenant_id: tenantId, gespraech: mitGespraech ? gespraechVon(callId) : null, nachlauf: null, begonnen: abgehoben, abgehoben, dauer: HOECHSTDAUER_S };
  await sql(EINGEHEND_SQL, [JSON.stringify([anruf])]);
  await sql(ZEILE_ANLEGEN_SQL, [callId, tenantId, "agent", begruessung(callId), abgehoben]);
}

async function sendeTexml(srv, pfad, { felder, signer, jetztMs }) {
  const roh = new URLSearchParams(felder).toString();
  const zeit = String(Math.floor(jetztMs / MS_JE_S));
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
  return antwort.status;
}

export const meldeEndstatus = (srv, { callId, signer, jetztMs, status = "completed", nummer = 1 }) =>
  sendeTexml(srv, `/voice/status?callId=${callId}`, { felder: { CallSid: sidVon(callId), CallStatus: status, SequenceNumber: String(nummer) }, signer, jetztMs });

export const meldeRueckfall = (srv, { callId, signer, jetztMs }) =>
  sendeTexml(srv, `/voice/el-rueckfall?callId=${callId}&quelle=frist`, { felder: { CallSid: sidVon(callId) }, signer, jetztMs });

export async function meldeLeitungAufgelegt(srv, { callId, leitung, signer, jetztMs, ursache = "normal_clearing" }) {
  const roh = JSON.stringify({ data: { id: `evt_${leitung}`, event_type: "call.hangup", payload: { call_control_id: leitung, hangup_cause: ursache } } });
  const zeit = String(Math.floor(jetztMs / MS_JE_S));
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
  return antwort.status;
}

export async function stelleZuUndBei503Erneut(zustellungen, zugleich) {
  const [antworten] = await Promise.all([Promise.all(zustellungen.map((stelleZu) => stelleZu())), zugleich?.()]);
  for (const [i, stelleZu] of zustellungen.entries()) {
    if (antworten[i] === HTTP_NOCH_EINMAL) antworten[i] = await stelleZu();
  }
  return antworten;
}

export const beideLeitungenAufgelegt = ([fuerErste, fuerZweite], angaben) =>
  stelleZuUndBei503Erneut([
    () => meldeLeitungAufgelegt(fuerErste, { ...angaben, leitung: calleeVon(angaben.callId) }),
    () => meldeLeitungAufgelegt(fuerZweite, { ...angaben, leitung: elVon(angaben.callId) }),
  ]);

export async function werkzeug(srv, name, argumente = {}) {
  const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, { language: "de", ...argumente })));
  if (antwort.isError) throw new Error(`${name}: ${JSON.stringify(antwort)}`);
  return antwort.structuredContent;
}

const FOLGEN_SQL = `SELECT
    (SELECT COALESCE(json_agg(body ORDER BY seq), '[]') FROM notification WHERE call_id = $1) AS meldungen,
    (SELECT COALESCE(json_agg(reason ORDER BY seq), '[]') FROM notification WHERE call_id = $1) AS gruende,
    (SELECT COALESCE(json_agg(text), '[]') FROM action_item WHERE call_id = $1) AS aufgaben,
    (SELECT count(*)::int FROM transcript_segment WHERE call_id = $1) AS zeilen`;

export async function folgenVon(sql, callId) {
  return (await sql(FOLGEN_SQL, [callId])).rows[0];
}
