import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LEBENSZEICHEN_FRIST_S } from "../../src/begriffe/speicher.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { adminAdresse, postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { warteBis } from "../pg-helpers.js";

const GRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;
const TOOL_TOKEN = "el-tool-token-testgeheim";
const FRIST_MS = 20_000;
const NICHT_MEHR_LEBEND_S = LEBENSZEICHEN_FRIST_S + 1;

const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: String(FRIST_MS),
  EL_CONSULT_DELIVERY_MS: String(FRIST_MS),
  EL_CONSULT_ACK_MS: "0",
  EL_CONSULT_ANSWER_MS: String(FRIST_MS),
  SHUTDOWN_DRAIN_TIMEOUT_MS: "4000",
  ELEVENLABS_RESULT_POLL_MS: "60000",
});

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164,
    goal, started_at, answered_at, elevenlabs_conversation_id, max_duration_s, instanz)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112345678',
    'Testziel', (now() - interval '10 minutes')::text, (now() - interval '10 minutes')::text, 'conv_' || $1, 3600,
    (SELECT kennung FROM instanz_lebenszeichen))`;
const ANRUF_SQL = "SELECT status, consults, instanz, consult_polled_at_ms > 0 AS abgefragt FROM call WHERE id = $1";
const NICHT_MEHR_LEBEND_SQL = `UPDATE instanz_lebenszeichen SET gemeldet_um = now() - make_interval(secs => $2)
  WHERE kennung = $1 AND gemeldet_um > now() - make_interval(secs => $3)`;

const alsErgebnis = async (abruf) => {
  const res = await abruf;
  return { status: res.status, body: await res.json() };
};

const abgebrochen = (fehler) => ({ abgebrochen: String(fehler) });

const frage = (srv, callId, question) =>
  alsErgebnis(
    abrufMitFrist(`${srv.localUrl}/webhooks/elevenlabs/consult`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-hermes-tool-token": TOOL_TOKEN },
      body: JSON.stringify({ conversation_id: `conv_${callId}`, question }),
    }),
  ).catch(abgebrochen);

const naechsteRueckfrage = (srv, callId) => alsErgebnis(abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult`)).catch(abgebrochen);

const beantworte = (srv, callId, { eventId, antwort }) =>
  alsErgebnis(
    abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: eventId, answers: [antwort] }),
    }),
  );

const laeuftNoch = ({ child }) => child.exitCode === null && child.signalCode === null;
const prozessende = (srv) => new Promise((resolve) => srv.child.once("exit", (code, signal) => resolve({ code, signal })));

function fahreHerunter(srv) {
  const ende = prozessende(srv);
  srv.child.kill("SIGTERM");
  return ende;
}

function brichHartAb(srv) {
  const ende = prozessende(srv);
  srv.child.kill("SIGKILL");
  return ende;
}

async function mitLaufendenAnrufen(t, anrufe, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const gestartet = [];
  const starte = async () => {
    const srv = await starteHermesAufEchtemPostgres(db.adresse, UMGEBUNG);
    gestartet.push(srv);
    await uhrAnhalten(srv);
    return srv;
  };
  const anruf = async (callId) => (await verwaltung.query(ANRUF_SQL, [callId])).rows[0];
  const rueckfragen = async (callId) => ((await anruf(callId)).consults ?? []).map(({ status, questions }) => [questions[0], status]);
  try {
    const srv = await starte();
    const aenderungen = await postgresAenderungen(t, db.adresse);
    for (const callId of anrufe) await verwaltung.query(LAUFENDER_ANRUF_SQL, [callId, BOOTSTRAP_TENANT_ID]);
    const bis = (bedingung) => warteBis(t, { quellen: [aenderungen], kind: srv.child, ausgabe: () => srv.stdout }, bedingung);
    await lauf({ srv, starte, anruf, rueckfragen, bis, sql: (text, parameter) => verwaltung.query(text, parameter) });
  } finally {
    await Promise.all(gestartet.filter(laeuftNoch).map((srv) => srv.stop()));
    await verwaltung.end();
  }
}

async function pruefeNeueRueckfrage(srv, callId, { eventId, question, antwort }) {
  const agent = frage(srv, callId, question);
  const abruf = naechsteRueckfrage(srv, callId);
  const ohneAntwort = agent.then((ergebnis) => assert.fail(`${callId} darf keine Rückfrage stellen: ${JSON.stringify(ergebnis)}`));
  assert.deepEqual(
    await Promise.race([abruf, ohneAntwort]),
    { status: HTTP_OK, body: { event: "consult", eventId, questions: [question] } },
    `der Auftraggeber bekommt zu ${callId} die neue Frage, nicht die alte`,
  );
  assert.deepEqual(await beantworte(srv, callId, { eventId, antwort }), { status: HTTP_OK, body: { accepted: true, merged_facts: 1 } });
  assert.deepEqual(
    await agent,
    { status: HTTP_OK, body: { status: "answered", reason: null, answer: antwort } },
    "der Agent bekommt genau die Antwort auf seine neue Frage",
  );
}

test("EL-NEUSTART: Fährt Hermes geordnet herunter, bekommen Agent und Auftraggeber eine Antwort statt einer gekappten Verbindung, und nach dem Neustart darf jeder Anruf wieder fragen", GRENZE, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufendenAnrufen(t, ["call_abgelaufen", "call_offen", "call_abruf"], async ({ srv, starte, anruf, rueckfragen, bis }) => {
    const abgelaufen = frage(srv, "call_abgelaufen", "Passt Montag?");
    await bis(async () => (await rueckfragen("call_abgelaufen")).length === 1);
    await uhrVorstellen(srv, FRIST_MS);
    assert.equal((await abgelaufen).body.status, "timeout");

    const agent = frage(srv, "call_offen", "Passt Dienstag?");
    const abruf = naechsteRueckfrage(srv, "call_abruf");
    await bis(async () => (await rueckfragen("call_offen")).length === 1 && (await anruf("call_abruf")).abgefragt);
    assert.deepEqual(await rueckfragen("call_abgelaufen"), [["Passt Montag?", "timed_out"]]);

    const ende = fahreHerunter(srv);
    const absage = await agent;
    assert.equal(absage.status, HTTP_OK, `der Agent bekommt eine Antwort: ${JSON.stringify(absage)}`);
    assert.equal(absage.body.status, "timeout");
    assert.ok(absage.body.answer, "der Agent bekommt einen Text, den er sagen kann");
    const freigegeben = await abruf;
    assert.equal(freigegeben.status, HTTP_OK, `der Auftraggeber bekommt eine Antwort: ${JSON.stringify(freigegeben)}`);
    assert.equal(freigegeben.body.event, "none");
    assert.deepEqual(await ende, { code: 0, signal: null }, "Hermes endet von selbst und ohne Fehler");

    const neu = await starte();
    for (const callId of ["call_abgelaufen", "call_offen"]) {
      assert.equal((await anruf(callId)).status, "active", `${callId} läuft weiter`);
      await pruefeNeueRueckfrage(neu, callId, { eventId: "c1", question: "Passt Mittwoch?", antwort: "Mittwoch passt." });
    }
  });
});

test("EL-NEUSTART: Bricht Hermes hart ab, schließt der Neustart die verwaiste Rückfrage, die Anrufe laufen weiter und dürfen wieder fragen", GRENZE, async (t) => {
  if (!postgresVorhanden()) return;
  await mitLaufendenAnrufen(t, ["call_verwaist", "call_unbeteiligt"], async ({ srv, starte, anruf, rueckfragen, bis, sql }) => {
    const agent = frage(srv, "call_verwaist", "Passt Montag?");
    await bis(async () => (await rueckfragen("call_verwaist")).length === 1);
    assert.deepEqual(await brichHartAb(srv), { code: null, signal: "SIGKILL" });
    await agent;
    assert.deepEqual(await rueckfragen("call_verwaist"), [["Passt Montag?", "open"]], "der Abbruch lässt die Rückfrage offen stehen");
    const { instanz } = await anruf("call_verwaist");
    const { rowCount } = await sql(NICHT_MEHR_LEBEND_SQL, [instanz, NICHT_MEHR_LEBEND_S, LEBENSZEICHEN_FRIST_S]);
    assert.equal(rowCount, 1, "der Anruf gehört der abgebrochenen Instanz, deren Lebenszeichen eben noch frisch war");

    const neu = await starte();
    assert.deepEqual(await rueckfragen("call_verwaist"), [["Passt Montag?", "expired"]]);
    assert.equal((await anruf("call_verwaist")).status, "active");
    assert.equal((await anruf("call_unbeteiligt")).status, "active");
    await pruefeNeueRueckfrage(neu, "call_verwaist", { eventId: "c1", question: "Passt Mittwoch?", antwort: "Mittwoch passt." });
    await pruefeNeueRueckfrage(neu, "call_unbeteiligt", { eventId: "c0", question: "Passt Donnerstag?", antwort: "Donnerstag passt." });
  });
});
