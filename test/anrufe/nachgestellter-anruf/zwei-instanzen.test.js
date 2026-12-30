import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import pg from "pg";

import { EL_CALL_BINDING_SIP_HEADER } from "../../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../../src/begriffe/anrufe.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, makeTelnyxSigner, mcpPost, nowSeconds, readToolResult, startIdp, toolCall } from "../../helpers.js";
import { makeJsonMessage, text } from "../../anthropic-sse-fixtures.js";
import { abrufMitFrist } from "../../gemeinsam/antwortfrist.mjs";
import { starteAnbieterServer } from "../../gemeinsam/anbieter-attrappe.mjs";
import { POSTGRES_VARIABLE } from "../../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../../gemeinsam/test-rolle.js";
import { vorspannMandantenUmgebung } from "../../gemeinsam/vorspann-fahrzeug.js";
import { warteBis } from "../../pg-helpers.js";
import { satzAusAuftrag } from "../../helpers/begruessungssatz.js";
import { uhrVorstellen } from "../../helpers/test-uhr.js";
import { CONV_ID } from "../../_iel-inbound-harness.js";
import VERTRAG from "../../../docs/mcp-vertrag.json" with { type: "json" };
import { calleeVon, elVon, meldePfad, starteAttrappe, vorspannUmgebung } from "../el-bein-attrappe.js";
import { mandantenAbruf, postgresAenderungen, postgresVorhanden, seedeMandant, starteHermesAufEchtemPostgres } from "../hermes-mit-postgres.js";
import { ERSTER_ABRUF_NACH_MS } from "../welt-nach-auflegen.js";

const ROTPROBE = process.env.NACHGESTELLTER_ANRUF_ROTPROBE ?? "";
const ROTPROBE_UMGEBUNG = {
  "signatur-aus": { SKIP_TWILIO_SIGNATURE_CHECK: "true" },
  "widget-aus": { MCP_UI_ENABLED: "false" },
};
const WERKZEUGE_OAUTH = VERTRAG.profile["http-oauth"].werkzeuge;
const MIME_DER_OBERFLAECHE = "text/html;profile=mcp-app";
const WIDGET_PRAEFIX = "ui://hermes/";

const MANDANT = { id: "t_nachgestellt_7220", sub: "sub-nachgestellt-7220", e164: "+4915110007220" };
const ZIEL = "+49 211 5557220";
const SPRACHE = "de";
const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";
const KENNUNG = "7220";
const AGENT_ID = `agent_${KENNUNG}`;
const HTTP_OK = 200;
const ABGELEHNT = [401, 403];
const ZEITGRENZE_MS = 180_000;
const ABFRAGE_TAKT_MS = "100";
const AUDIO_BYTES = 200_000;
const ZEILEN = ["Guten Tag, hier spricht ein KI-Assistent.", "Donnerstag um zehn passt."];
const ZUSAMMENFASSUNG = "Termin am Donnerstag um 10 Uhr vereinbart.";
const GESPRAECH_LAEUFT = Object.freeze({ conversation_id: CONV_ID, status: "in-progress", transcript: [], metadata: {} });
const GESPRAECH_FERTIG = Object.freeze({
  conversation_id: CONV_ID,
  status: "done",
  transcript: [{ role: "agent", message: ZEILEN[0] }, { role: "user", message: ZEILEN[1] }],
  analysis: { call_successful: "success", transcript_summary: ZUSAMMENFASSUNG },
  metadata: { call_duration_secs: 60, cost_fiat: 0.12, phone_call: { direction: "outbound", call_id: "sip_7220" } },
});
const MODELL_URTEIL = Object.freeze({
  summary: ZUSAMMENFASSUNG,
  actionItems: [],
  objective_achieved: true,
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: ZEILEN[1] },
});
const modellAntwort = makeJsonMessage("msg_7220");
const ANRUF_SQL = "SELECT status, answered_at, stream_token, from_e164, elevenlabs_conversation_id, billed_at FROM call WHERE id = $1";

function verwaltungsAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function starteElAttrappe() {
  const el = { antwort: GESPRAECH_LAEUFT, setzeAntwort: (antwort) => (el.antwort = antwort) };
  const server = http.createServer((anfrage, antwort) => {
    anfrage.resume();
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
    }
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(el.antwort));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  el.url = `http://127.0.0.1:${server.address().port}`;
  el.close = () => {
    server.closeAllConnections();
    return new Promise((fertig) => server.close(fertig));
  };
  return el;
}

async function datenbankMitMandant(t, { umgebung, aufraeumen }) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: verwaltungsAdresse(db.adresse) });
  await verwaltung.connect();
  aufraeumen.push(() => verwaltung.end());
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const schemaLauf = await starteHermesAufEchtemPostgres(db.adresse, umgebung);
  await schemaLauf.stop();
  await seedeMandant(sql, MANDANT);
  const aenderungen = await postgresAenderungen(t, db.adresse);
  aufraeumen.push(() => aenderungen.schliessen());
  return { db, sql, aenderungen };
}

async function starteInstanz(db, { umgebung, aufraeumen }) {
  const srv = await starteHermesAufEchtemPostgres(db.adresse, umgebung);
  aufraeumen.push(() => srv.stop());
  return srv;
}

async function starteAnbieter(aufraeumen) {
  const idp = await startIdp();
  aufraeumen.push(() => idp.close());
  const telnyx = await starteAttrappe();
  aufraeumen.push(() => telnyx.close());
  const el = await starteElAttrappe();
  aufraeumen.push(() => el.close());
  const modell = await starteAnbieterServer(({ res }) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(modellAntwort([text(JSON.stringify(MODELL_URTEIL))])));
  });
  aufraeumen.push(() => modell.close());
  return { idp, telnyx, el, modell, signer: makeTelnyxSigner() };
}

function hermesUmgebung({ idp, telnyx, el, modell, signer }) {
  return {
    ANTHROPIC_BASE_URL: modell.url,
    ...vorspannUmgebung({ attrappe: telnyx, signer, publicUrl: "https://agent.test", kennung: KENNUNG }),
    ELEVENLABS_API_BASE: el.url,
    ELEVENLABS_RESULT_POLL_MS: ABFRAGE_TAKT_MS,
    MCP_AUTH: "oauth",
    OAUTH_ISSUER_URL: idp.issuer,
    MULTI_TENANT: "true",
    ...vorspannMandantenUmgebung([MANDANT.id]),
    MCP_UI_ENABLED: "true",
    RETENTION_DAYS: "7",
    ...(ROTPROBE_UMGEBUNG[ROTPROBE] ?? {}),
  };
}

async function baueWelt(t, { zweiInstanzen, aufraeumen }) {
  const anbieter = await starteAnbieter(aufraeumen);
  const aufbau = { umgebung: hermesUmgebung(anbieter), aufraeumen };
  const haupt = await datenbankMitMandant(t, aufbau);
  const a = await starteInstanz(haupt.db, aufbau);
  const fuerB = zweiInstanzen && ROTPROBE === "getrennt" ? await datenbankMitMandant(t, aufbau) : haupt;
  const b = zweiInstanzen ? await starteInstanz(fuerB.db, aufbau) : null;
  const quellen = [...new Set([haupt.aenderungen, fuerB.aenderungen])];
  const instanzen = [a, b].filter(Boolean);
  const warten = (bedingung) => warteBis(t, { quellen: [...quellen, ...instanzen.map((srv) => srv.ereignisse)] }, bedingung);
  const token = await anbieter.idp.sign({ sub: MANDANT.sub });
  return { ...anbieter, a, b, sql: haupt.sql, token, warten };
}

async function mitNachgestelltemAnruf(t, { zweiInstanzen }, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const aufraeumen = [];
  try {
    return await lauf(await baueWelt(t, { zweiInstanzen, aufraeumen }));
  } finally {
    for (const schritt of aufraeumen.reverse()) await schritt();
  }
}

let ereignisZaehler = 0;
function telnyxRumpf(callId, typ, { bein = calleeVon(callId), status } = {}) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  return JSON.stringify({ data: { id: `evt-7220-${(ereignisZaehler += 1)}`, event_type: typ, payload } });
}

function sendeTelnyx(srv, { callId, bein = calleeVon(callId), rumpf, koepfe }) {
  return abrufMitFrist(`${srv.localUrl}${meldePfad(callId, bein)}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...koepfe },
    body: rumpf,
  });
}

function signiert(signer, rumpf) {
  const zeit = String(nowSeconds());
  return { "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, rumpf) };
}

const telnyxEreignis = (srv, { signer, callId, typ, ...optionen }) => {
  const rumpf = telnyxRumpf(callId, typ, optionen);
  return sendeTelnyx(srv, { callId, bein: optionen.bein, rumpf, koepfe: signiert(signer, rumpf) });
};

async function mcp(srv, token, nachricht) {
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, nachricht));
}

const werkzeug = (srv, token, { name, argumente = {} }) => mcp(srv, token, toolCall(name, argumente));

async function platziere(srv, token) {
  const antwort = await werkzeug(srv, token, { name: "place_call", argumente: { to: ZIEL, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), language: SPRACHE } });
  assert.notEqual(antwort?.isError, true, JSON.stringify(antwort));
  return antwort.structuredContent.call_id;
}

async function anrufZeile(sql, callId) {
  const { rows } = await sql(ANRUF_SQL, [callId]);
  return rows[0];
}

function initAnfrage(srv, { zeile, token = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN }) {
  return abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token === null ? {} : { [INIT_TOKEN_HEADER]: token }) },
    body: JSON.stringify({ agent_id: AGENT_ID, conversation_id: CONV_ID, called_number: zeile.from_e164, sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: zeile.stream_token } }),
  });
}

const aktionen = (telnyx, bein, aktion) => telnyx.anfragen.filter((anfrage) => anfrage.pfad === `/v2/calls/${bein}/actions/${aktion}`);
const gewaehlt = (telnyx, nachsilbe) => telnyx.waehlbefehle.filter((befehl) => befehl.endsWith(nachsilbe));

async function platziereBisGewaehlt({ start, telnyx, token, warten }) {
  const callId = await platziere(start, token);
  await warten(() => gewaehlt(telnyx, callId).length === 1);
  return callId;
}

async function meldungenBisAbschluss({ callId, ereignisZiel, sql, telnyx, el, signer, warten }) {
  assert.equal((await telnyxEreignis(ereignisZiel, { signer, callId, typ: "call.answered" })).status, HTTP_OK, "Instanz nimmt call.answered an");
  await warten(() => aktionen(telnyx, calleeVon(callId), "playback_start").length === 1);
  await warten(() => gewaehlt(telnyx, "-el").length === 1);
  const init = await initAnfrage(ereignisZiel, { zeile: await anrufZeile(sql, callId) });
  assert.equal(init.status, HTTP_OK, "die Init-Anfrage bindet die Konversation");
  await warten(async () => (await anrufZeile(sql, callId))?.elevenlabs_conversation_id === CONV_ID);
  await telnyxEreignis(ereignisZiel, { signer, callId, typ: "call.playback.ended", status: "completed" });
  await telnyxEreignis(ereignisZiel, { signer, callId, typ: "call.answered", bein: elVon(callId) });
  await warten(() => aktionen(telnyx, calleeVon(callId), "bridge").length === 1);
  el.setzeAntwort(GESPRAECH_FERTIG);
  await telnyxEreignis(ereignisZiel, { signer, callId, typ: "call.hangup" });
  await warten(async () => {
    const zeile = await anrufZeile(sql, callId);
    return zeile?.status === "completed" && zeile.billed_at;
  });
}

async function werkzeugListe(srv, token) {
  return (await mcp(srv, token, { jsonrpc: "2.0", id: 2, method: "tools/list" })).tools;
}

async function widgetUriVonPlaceCall(srv, token) {
  const placeCall = (await werkzeugListe(srv, token)).find((eintrag) => eintrag.name === "place_call");
  return placeCall?._meta?.ui?.resourceUri;
}

async function widgetInhalt(srv, token, uri) {
  const gelesen = await mcp(srv, token, { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri } });
  return gelesen?.contents?.[0];
}

async function ausgewertetesErgebnis({ srv, token, callId, warten }) {
  await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
  return warten(async () => {
    const ergebnis = await werkzeug(srv, token, { name: "get_call_result", argumente: { call_id: callId, language: SPRACHE } });
    return ergebnis?.structuredContent?.result_pending === false ? ergebnis : null;
  });
}

function transkriptTexte(transkript) {
  return (transkript ?? []).map((zeile) => zeile.text ?? zeile.message);
}

async function gespeicherteTranskriptZeilen(sql, callId) {
  const { rows } = await sql("SELECT count(*)::int AS n FROM transcript_segment WHERE call_id = $1", [callId]);
  return rows[0].n;
}

test("Nachgestellter Anruf: Zustand über zwei Instanzen – place_call auf A, Meldungen an B, Ergebnis auf A und B abgeschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachgestelltemAnruf(t, { zweiInstanzen: true }, async ({ a, b, sql, telnyx, el, signer, token, warten }) => {
    const callId = await platziereBisGewaehlt({ start: a, telnyx, token, warten });
    const aufBVorher = await werkzeug(b, token, { name: "get_call_status", argumente: { call_id: callId, language: SPRACHE } });
    assert.equal(aufBVorher.structuredContent?.call_id, callId, `B kennt den auf A gestarteten Anruf: ${JSON.stringify(aufBVorher)}`);
    await meldungenBisAbschluss({ callId, ereignisZiel: b, sql, telnyx, el, signer, warten });
    const status = await werkzeug(a, token, { name: "get_call_status", argumente: { call_id: callId, language: SPRACHE } });
    assert.equal(status.structuredContent?.status, "completed", `get_call_status auf A meldet completed: ${JSON.stringify(status)}`);
    const ergebnis = await ausgewertetesErgebnis({ srv: a, token, callId, warten });
    assert.equal(ergebnis.structuredContent.result_summary, ZUSAMMENFASSUNG, "get_call_result auf A trägt die Zusammenfassung der Attrappe");
    assert.equal(await gespeicherteTranskriptZeilen(sql, callId), 0, "mit gespeicherter Zusammenfassung ist das Transkript des beendeten Anrufs in der Datenbank gelöscht");
    assert.deepEqual(transkriptTexte(ergebnis._meta?.transcript), [], "get_call_result auf A liefert für den beendeten Anruf keinen Gesprächsverlauf mehr");
    const zustand = await (await mandantenAbruf(b, MANDANT.sub).hole("/api/state")).json();
    const aufB = zustand.calls?.find((eintrag) => eintrag.id === callId);
    assert.equal(aufB?.status, "completed", `GET /api/state auf B meldet den Anruf als completed: ${JSON.stringify(aufB)}`);
    assert.equal(aufB.summary, ZUSAMMENFASSUNG, "GET /api/state auf B trägt die Zusammenfassung der Attrappe");
    assert.deepEqual(transkriptTexte(aufB.transcript), [], "GET /api/state auf B liefert für den beendeten Anruf keinen Gesprächsverlauf mehr");
  });
});

test("Nachgestellter Anruf: Signaturprüfung – nur signierte Telnyx-Meldungen und Init-Anfragen mit Token werden angenommen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachgestelltemAnruf(t, { zweiInstanzen: false }, async ({ a, sql, telnyx, signer, token, warten }) => {
    const callId = await platziere(a, token);
    await warten(() => gewaehlt(telnyx, callId).length === 1);
    const vorher = await anrufZeile(sql, callId);
    const rumpf = telnyxRumpf(callId, "call.answered");
    const fremd = await sendeTelnyx(a, { callId, rumpf, koepfe: signiert(makeTelnyxSigner(), rumpf) });
    assert.ok(ABGELEHNT.includes(fremd.status), `eine Meldung mit fremder Signatur wird abgelehnt, Status ${fremd.status}`);
    const ohne = await sendeTelnyx(a, { callId, rumpf, koepfe: {} });
    assert.ok(ABGELEHNT.includes(ohne.status), `eine Meldung ohne Signaturköpfe wird abgelehnt, Status ${ohne.status}`);
    assert.deepEqual(await anrufZeile(sql, callId), vorher, "abgelehnte Meldungen ändern den Anruf nicht");
    for (const initToken of [null, "falsches-init-token"]) {
      const init = await initAnfrage(a, { zeile: vorher, token: initToken });
      assert.ok(ABGELEHNT.includes(init.status), `eine Init-Anfrage ${initToken === null ? "ohne" : "mit falschem"} Token wird abgelehnt, Status ${init.status}`);
    }
    assert.equal((await anrufZeile(sql, callId)).elevenlabs_conversation_id, null, "eine abgelehnte Init-Anfrage bindet keine Konversation");
    const gueltig = await sendeTelnyx(a, { callId, rumpf, koepfe: signiert(signer, rumpf) });
    assert.equal(gueltig.status, HTTP_OK, "eine Meldung mit gültiger Signatur wird angenommen");
  });
});

test("Nachgestellter Anruf: Entfernte Werkzeuge – tools/list auf A und B nennt genau die Werkzeuge des Vertrags, get_agent_status antwortet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachgestelltemAnruf(t, { zweiInstanzen: true }, async ({ a, b, token }) => {
    for (const [name, srv] of [["A", a], ["B", b]]) {
      const liste = await werkzeugListe(srv, token);
      assert.deepEqual(liste.map((eintrag) => eintrag.name).sort(), [...WERKZEUGE_OAUTH].sort(), `tools/list auf ${name} nennt genau die Werkzeuge aus http-oauth`);
      const status = await werkzeug(srv, token, { name: "get_agent_status", argumente: { language: SPRACHE } });
      assert.ok(status, `get_agent_status auf ${name} liefert ein Ergebnis`);
      assert.notEqual(status.isError, true, `get_agent_status auf ${name} ohne isError: ${JSON.stringify(status)}`);
    }
  });
});

test("Nachgestellter Anruf: Anrufstart bis Ergebnis im Widget – place_call nennt das Anruf-Widget, resources/read liefert es, get_call_result ist abgeschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitNachgestelltemAnruf(t, { zweiInstanzen: false }, async ({ a, sql, telnyx, el, signer, token, warten }) => {
    const uri = await widgetUriVonPlaceCall(a, token);
    assert.ok(String(uri ?? "").startsWith(WIDGET_PRAEFIX), `place_call nennt die URI des Anruf-Widgets, gefunden: ${uri}`);
    const inhalt = await widgetInhalt(a, token, uri);
    assert.equal(inhalt?.mimeType, MIME_DER_OBERFLAECHE, "resources/read liefert das Widget mit dem MIME-Typ der Oberfläche");
    assert.ok(String(inhalt.text ?? inhalt.blob ?? "").length > 0, "resources/read liefert nicht leeren Inhalt");
    const callId = await platziereBisGewaehlt({ start: a, telnyx, token, warten });
    await meldungenBisAbschluss({ callId, ereignisZiel: a, sql, telnyx, el, signer, warten });
    const status = await werkzeug(a, token, { name: "get_call_status", argumente: { call_id: callId, language: SPRACHE } });
    assert.equal(status.structuredContent?.status, "completed", `get_call_status meldet completed: ${JSON.stringify(status)}`);
    const ergebnis = await ausgewertetesErgebnis({ srv: a, token, callId, warten });
    assert.equal(ergebnis.structuredContent.result_summary, ZUSAMMENFASSUNG, "get_call_result trägt die Zusammenfassung der Attrappe");
  });
});
