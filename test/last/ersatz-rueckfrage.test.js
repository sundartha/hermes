import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { mandantenAbruf, mitHermesAufPostgresMitMandanten, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_MANDANTEN_TOKEN, ERSATZ_WERKZEUG_TOKEN, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const ANRUF_ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KURZES_GESPRAECH_MS = 1;
const GEHALTENE_ANFRAGE_MS = 60_000;
const ERGEBNIS_ABFRAGE_MS = "200";
const AGENT_ID = "agent_ersatz_rueckfrage";
const ZIEL = "+4915112340779";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const RUECKFRAGE_PFAD = "/webhooks/elevenlabs/consult";
const WERKZEUG_KOPF = "x-hermes-tool-token";
const BINDUNGS_TOKEN = "bindung-ersatz-rueckfrage";
const ANTWORT = "Ja, Donnerstag passt.";

const MANDANT = Object.freeze({ id: "tenant_ersatz_rf", sub: "sub-ersatz-rf", e164: "+4930555000303", ...kontingentSaat() });

const RUECKFRAGE_UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN,
});

const nichtLeer = (text) => typeof text === "string" && text.trim().length > 0;
const DURCHGELEITET_OHNE = new Set(["host", "content-length", "connection", "transfer-encoding"]);
const kopfZumWeiterleiten = (kopf) => Object.fromEntries(Object.entries(kopf).filter(([name]) => !DURCHGELEITET_OHNE.has(name)));

function ereignisTyp(roh) {
  try {
    return JSON.parse(roh.toString())?.data?.event_type ?? null;
  } catch {
    return null;
  }
}

function weiterleiten(ziel, anfrage, roh) {
  return abrufMitFrist(
    `${ziel}${anfrage.url}`,
    { method: anfrage.method, headers: kopfZumWeiterleiten(anfrage.headers), body: roh },
    { wartezeitMs: GEHALTENE_ANFRAGE_MS },
  );
}

async function starteDurchleitung(t) {
  const ziel = { url: null };
  const meldungen = [];
  const quelle = new EventEmitter();
  const folge = { zaehler: 0 };
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", async () => {
      const roh = Buffer.concat(teile);
      const eintrag = { pfad: anfrage.url.split("?")[0], kopf: anfrage.headers, ereignis: ereignisTyp(roh), eingang: (folge.zaehler += 1), status: null, fertig: null };
      meldungen.push(eintrag);
      quelle.emit("aenderung", "durchleitung");
      try {
        const weiter = await weiterleiten(ziel.url, anfrage, roh);
        const koerper = Buffer.from(await weiter.arrayBuffer());
        Object.assign(eintrag, { status: weiter.status, fertig: (folge.zaehler += 1) });
        antwort.writeHead(weiter.status, { "content-type": weiter.headers.get("content-type") ?? "text/plain" });
        antwort.end(koerper);
      } catch (fehler) {
        Object.assign(eintrag, { status: `nicht erreichbar: ${fehler.message}`, fertig: (folge.zaehler += 1) });
        antwort.writeHead(502);
        antwort.end();
      }
      quelle.emit("aenderung", "durchleitung");
    });
  });
  t.after(() => server.close());
  return { url: server.url, quelle, zeigeAuf: (url) => (ziel.url = url), meldungen: () => [...meldungen] };
}

async function telnyxSchluessel(ersatz) {
  const antwort = await ersatz.hole("/ersatz/telnyx-schluessel");
  return (await antwort.text()).trim();
}

const hermesUmgebung = (ersatzUrl, schluessel) => ({
  ...RUECKFRAGE_UMGEBUNG,
  TELNYX_API_BASE: ersatzUrl,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  ELEVENLABS_API_BASE: ersatzUrl,
  ANTHROPIC_BASE_URL: ersatzUrl,
  TELNYX_PUBLIC_KEY: schluessel,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS,
});

const ANRUF_SQL = "SELECT status, summary FROM call WHERE id = $1";

async function rueckfrageInHermes(srv, callId) {
  const kopf = { "content-type": "application/json", "X-Internal-Identity": MANDANT.sub };
  let ereignis = { event: "none" };
  while (ereignis.event === "none") {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult`, { headers: kopf }, { wartezeitMs: GEHALTENE_ANFRAGE_MS });
    assert.equal(antwort.status, HTTP_OK, `GET /api/calls/${callId}/consult antwortet 200`);
    ereignis = await antwort.json();
  }
  return ereignis;
}

function beantworte(srv, callId, eventId) {
  return abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult/answer`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Internal-Identity": MANDANT.sub },
    body: JSON.stringify({ event_id: eventId, status: "final", answers: [ANTWORT] }),
  });
}

const rueckfrageVon = (durchleitung) => durchleitung.meldungen().find((eintrag) => eintrag.pfad === RUECKFRAGE_PFAD);
const aufgelegtVon = (durchleitung) => durchleitung.meldungen().find((eintrag) => eintrag.ereignis === "call.hangup");

test("ERSATZ-RUECKFRAGE-1: mit ERSATZ_RUECKFRAGE_ANTEIL=100 stellt der Ersatz waehrend des Gespraechs eine Rueckfrage, Hermes zeigt und beantwortet sie, und das Gespraech endet erst danach", { timeout: ANRUF_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: durchleitung.url,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN,
    ERSATZ_GESPRAECH_MS: String(KURZES_GESPRAECH_MS),
    ERSATZ_RUECKFRAGE_ANTEIL: "100",
  });
  const optionen = { env: hermesUmgebung(ersatz.url, await telnyxSchluessel(ersatz)), mandanten: [MANDANT] };
  await mitHermesAufPostgresMitMandanten(t, optionen, async ({ srv, sql, warteBis: warteAufHermes }) => {
    durchleitung.zeigeAuf(srv.localUrl);
    const start = await mandantenAbruf(srv, MANDANT.sub).rufeAn(ZIEL);
    assert.equal(start.status, HTTP_OK, `der Anrufstart ueber POST /api/calls gelingt: ${await start.clone().text()}`);
    const { callId } = await start.json();
    const ereignis = await rueckfrageInHermes(srv, callId);
    assert.equal(ereignis.event, "consult", `die Rueckfrage des Ersatzes ist in Hermes am Anruf sichtbar, bekam ${JSON.stringify(ereignis)}`);
    assert.ok(ereignis.questions?.some(nichtLeer), `die Rueckfrage hat eine nicht leere Frage, bekam ${JSON.stringify(ereignis)}`);
    const gestellt = rueckfrageVon(durchleitung);
    assert.equal(gestellt.kopf[WERKZEUG_KOPF], ERSATZ_WERKZEUG_TOKEN, `der Ersatz schickt die Rueckfrage mit ${WERKZEUG_KOPF} gleich ELEVENLABS_TOOL_TOKEN`);
    assert.equal(gestellt.status, null, "Hermes haelt die Rueckfrage offen, bis sie beantwortet ist");
    assert.equal(aufgelegtVon(durchleitung), undefined, "solange die Rueckfrage offen ist, legt der Ersatz nicht auf");
    assert.equal((await sql(ANRUF_SQL, [callId])).rows[0].status, "active", "solange die Rueckfrage offen ist, laeuft der Anruf in Hermes weiter");
    const beantwortet = await beantworte(srv, callId, ereignis.eventId);
    assert.equal(beantwortet.status, HTTP_OK, `Hermes nimmt die Antwort auf die Rueckfrage an: ${await beantwortet.clone().text()}`);
    await warteBis(t, { quellen: [durchleitung.quelle] }, () => rueckfrageVon(durchleitung).status !== null);
    assert.equal(rueckfrageVon(durchleitung).status, HTTP_OK, "Hermes antwortet dem Ersatz auf die Rueckfrage mit 200");
    const zeile = await warteAufHermes(t, async () => {
      const [gelesen] = (await sql(ANRUF_SQL, [callId])).rows;
      return gelesen.status !== "active" && (gelesen.status !== "completed" || gelesen.summary) ? gelesen : null;
    });
    assert.equal(zeile.status, "completed", "nach der beantworteten Rueckfrage endet der Anruf completed");
    const aufgelegt = aufgelegtVon(durchleitung);
    assert.ok(aufgelegt, "der Ersatz legt nach der Rueckfrage auf");
    assert.ok(aufgelegt.eingang > rueckfrageVon(durchleitung).fertig, "call.hangup kommt erst, nachdem Hermes die Rueckfrage beantwortet hat");
  });
});

async function starteGespraechsEmpfaenger(t) {
  return starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === INIT_PFAD) return antworteMit(antwort, HTTP_OK, { type: "conversation_initiation_client_data", dynamic_variables: { tenant_token: ERSATZ_MANDANTEN_TOKEN } });
    if (meldung.pfad === RUECKFRAGE_PFAD) return antworteMit(antwort, HTTP_OK, { result: "answered", answer: ANTWORT });
    return antworteMit(antwort, HTTP_OK);
  });
}

async function fuehreGespraech(t, anteil) {
  const empfaenger = await starteGespraechsEmpfaenger(t);
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: empfaenger.url,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN,
    ERSATZ_GESPRAECH_MS: String(KURZES_GESPRAECH_MS),
    ERSATZ_RUECKFRAGE_ANTEIL: anteil,
  });
  const callId = `anteil${anteil}`;
  const bein = `cc_callee_${callId}`;
  const quellen = [empfaenger.quelle];
  await waehleAngerufenen(ersatz, { callId, von: MANDANT.e164, ziel: ZIEL });
  await warteBis(t, { quellen }, () => empfaenger.meldungen().some((meldung) => meldung.ereignis === "call.answered" && meldung.bein === bein));
  await waehleElBein(ersatz, { callId, von: MANDANT.e164, agentId: AGENT_ID, token: BINDUNGS_TOKEN });
  await warteBis(t, { quellen }, () => empfaenger.meldungen().some((meldung) => meldung.ereignis === "call.hangup" && meldung.bein === bein));
  return empfaenger.meldungen();
}

test("ERSATZ-RUECKFRAGE-2: mit ERSATZ_RUECKFRAGE_ANTEIL=100 kommt die Rueckfrage mit Werkzeug-Token, conversation_id, Frage und Mandanten-Token vor call.hangup, mit 0 kommt keine", { timeout: ZEITGRENZE_MS }, async (t) => {
  const mit = await fuehreGespraech(t, "100");
  const bindung = mit.find((meldung) => meldung.pfad === INIT_PFAD);
  const rueckfragen = mit.filter((meldung) => meldung.pfad === RUECKFRAGE_PFAD);
  assert.equal(rueckfragen.length, 1, `mit Anteil 100 schickt der Ersatz genau eine Rueckfrage an ${RUECKFRAGE_PFAD}, gesehen ${JSON.stringify(mit.map((meldung) => meldung.pfad))}`);
  const [rueckfrage] = rueckfragen;
  assert.equal(rueckfrage.kopf[WERKZEUG_KOPF], ERSATZ_WERKZEUG_TOKEN, `die Rueckfrage traegt ${WERKZEUG_KOPF} gleich ELEVENLABS_TOOL_TOKEN`);
  assert.equal(rueckfrage.daten?.conversation_id, bindung.daten.conversation_id, "die Rueckfrage nennt das gebundene Gespraech");
  assert.ok(nichtLeer(rueckfrage.daten?.question), `die Rueckfrage hat eine nicht leere Frage, bekam ${JSON.stringify(rueckfrage.daten)}`);
  assert.equal(rueckfrage.daten?.tenant_token, ERSATZ_MANDANTEN_TOKEN, "die Rueckfrage traegt den Mandanten-Token aus dynamic_variables der Init-Antwort");
  assert.ok(mit.indexOf(rueckfrage) < mit.findIndex((meldung) => meldung.ereignis === "call.hangup"), "die Rueckfrage kommt vor call.hangup");
  const ohne = await fuehreGespraech(t, "0");
  assert.deepEqual(ohne.filter((meldung) => meldung.pfad === RUECKFRAGE_PFAD), [], "mit Anteil 0 schickt der Ersatz keine Rueckfrage");
});
