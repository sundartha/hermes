import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { DOMESTIC_TEST_NUMBER, mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { ANRUF_ANLEGEN_SQL, MINUTENTAKT_AUF_SIGNAL, MINUTE_MS, STUNDE_MS, ZEILE_ANLEGEN_SQL, starteMinutenlauf, vorMs } from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_SERVERFEHLER = 500;
const ANGENOMMEN_VOR_S = 20;
const LAENGER_ALS_ZWEI_MINUTEN_MS = 3 * MINUTE_MS;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const ZUSAMMENFASSUNG = "Termin am Dienstag um 14 Uhr vereinbart.";
const KURZFASSUNG = "Vorlaeufige Kurzfassung von ElevenLabs 8555.";
const AUFGABE = "Termin am Dienstag in den Kalender eintragen";

const MODELL_URTEIL = {
  summary: ZUSAMMENFASSUNG,
  actionItems: [AUFGABE],
  objective_achieved: true,
  outcome: "Termin am Dienstag um 14 Uhr.",
  commitments: [],
  counterparty_commitments: [],
  open_points: [],
  next_step: null,
  facts: [],
};

const modell = { art: "ok", anfragen: [], gehalten: [], ereignisse: new EventEmitter() };

function antworteOk(antwort) {
  antwort.setHeader("content-type", "application/json");
  antwort.end(JSON.stringify({
    id: "msg_8555_nachholen",
    type: "message",
    role: "assistant",
    model: "claude-haiku-4-5",
    content: [{ type: "text", text: JSON.stringify(MODELL_URTEIL) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 30 },
  }));
}

function antworteFehler(antwort) {
  antwort.writeHead(HTTP_SERVERFEHLER, { "content-type": "application/json" });
  antwort.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "Modell gestoert 8555" } }));
}

const modellServer = http.createServer((anfrage, antwort) => {
  let koerper = "";
  anfrage.on("data", (teil) => {
    koerper += teil.toString();
  });
  anfrage.on("end", () => {
    modell.anfragen.push(koerper);
    modell.ereignisse.emit("aenderung");
    if (modell.art === "fehler") return antworteFehler(antwort);
    if (modell.art === "haengt") return modell.gehalten.push(() => antworteOk(antwort));
    return antworteOk(antwort);
  });
});
await new Promise((bereit) => modellServer.listen(0, "127.0.0.1", bereit));
after(() => new Promise((zu) => {
  for (const loese of modell.gehalten.splice(0)) loese();
  modellServer.close(zu);
}));

function gibGehalteneFrei() {
  modell.art = "ok";
  for (const loese of modell.gehalten.splice(0)) loese();
}

const callId = (name) => `call_8555_nachholen_${name}`;
const kennung = (name) => `KENNUNG-${name}-8555`;
const modellAnfragenFuer = (name) => modell.anfragen.filter((koerper) => koerper.includes(kennung(name))).length;

const gespraech = (name) => [
  { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel." },
  { role: "caller", text: `Praxis ${kennung(name)}, Dienstag 14 Uhr passt.` },
  { role: "agent", text: "Danke, dann ist Dienstag 14 Uhr eingetragen." },
];

function laufenderAnruf(name, felder = {}) {
  const angenommenUm = isoVor(ANGENOMMEN_VOR_S);
  return seedCall({
    id: callId(name),
    direction: "outbound",
    status: "active",
    goal: "Termin vereinbaren",
    startedAt: angenommenUm,
    answeredAt: angenommenUm,
    maxDurationS: 3600,
    transcript: gespraech(name).map((zeile) => ({ ...zeile, at: angenommenUm })),
    ...felder,
  });
}

function laufenderElAnruf(name) {
  return laufenderAnruf(name, {
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    from: DOMESTIC_TEST_NUMBER.e164,
    summary: KURZFASSUNG,
    objectiveAchieved: "unclear",
  });
}

const EL_NUMMER = {
  id: "num_8555_el",
  e164: DOMESTIC_TEST_NUMBER.e164,
  tenantId: BOOTSTRAP_TENANT_ID,
  provider: "telnyx",
  status: "active",
  providerNumberId: null,
};

async function starte({ anrufe = [], numbers = [] } = {}) {
  return starteHermesAufPglite({
    seed: seedState({ settings: { allowSummaries: true }, calls: anrufe, numbers }),
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${modellServer.address().port}`,
      LLM_MAX_RETRIES: "0",
      LLM_REQUEST_TIMEOUT_MS: "120000",
      LLM_BREAKER_THRESHOLD: "1000",
      ...MINUTENTAKT_AUF_SIGNAL,
    },
  });
}

function beendeUeberStatus(srv, name) {
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId(name)}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
}

async function beende(srv, name) {
  const antwort = await beendeUeberStatus(srv, name);
  assert.equal(antwort.status, HTTP_OK);
  await srv.abschlussAbwarten();
}

async function warteAufGescheiterteZusammenfassung(t, srv, name) {
  await srv.warteBis(t, () => modellAnfragenFuer(name) >= 1 && srv.stdout.includes("[summary]"), [modell.ereignisse]);
}

const STAND_SQL = `SELECT summary, transcript_closed_at,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen,
  (SELECT count(*)::int FROM action_item a WHERE a.call_id = c.id) AS aufgaben
  FROM call c WHERE c.id = $1`;
const ENDE_ZURUECKDATIEREN_SQL = "UPDATE call SET ended_at = $2 WHERE id = $1";
const BEENDEN_MIT_STATUS_SQL = "UPDATE call SET status = $2, ended_at = $3 WHERE id = $1";

const standVon = async (srv, name) => (await srv.sql(STAND_SQL, [callId(name)])).rows[0];
const endeVorMehrAlsZweiMinuten = (srv, name) => srv.sql(ENDE_ZURUECKDATIEREN_SQL, [callId(name), vorMs(LAENGER_ALS_ZWEI_MINUTEN_MS)]);

async function beendetOhneAbschluss(srv, name, { status = "completed", endeVorMs = LAENGER_ALS_ZWEI_MINUTEN_MS } = {}) {
  const beginn = vorMs(endeVorMs + 5 * MINUTE_MS);
  await srv.sql(ANRUF_ANLEGEN_SQL, [callId(name), BOOTSTRAP_TENANT_ID, beginn]);
  for (const zeile of gespraech(name)) await srv.sql(ZEILE_ANLEGEN_SQL, [callId(name), BOOTSTRAP_TENANT_ID, zeile.role, zeile.text, beginn]);
  await srv.sql(BEENDEN_MIT_STATUS_SQL, [callId(name), status, vorMs(endeVorMs)]);
}

async function geschlossenNachLauf(t, srv, name) {
  starteMinutenlauf(srv);
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId(name)));
}

let zeugen = 0;
async function einLaufIstDurch(t, srv) {
  zeugen += 1;
  const zeuge = `zeuge_${zeugen}`;
  await beendetOhneAbschluss(srv, zeuge, { status: "failed" });
  await geschlossenNachLauf(t, srv, zeuge);
}

async function ergebnisVon(srv, name) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: callId(name), language: "de" }));
  return (await readToolResult(antwort)).structuredContent;
}

async function meldungenMit(srv, name, text) {
  const { notifications } = await srv.leseSpeicher();
  return notifications.filter((eintrag) => eintrag.callId === callId(name) && String(eintrag.body).includes(text));
}

async function erwarteTranskriptBleibt(srv, name) {
  const stand = await standVon(srv, name);
  assert.equal(stand.zeilen, gespraech(name).length, "scheitert die Zusammenfassung, bleibt das Transkript für den nächsten Versuch");
  assert.equal(stand.transcript_closed_at, null, "das Transkript ist nicht geschlossen, solange keine Zusammenfassung gespeichert ist");
  assert.equal((await meldungenMit(srv, name, ZUSAMMENFASSUNG)).length, 0, "ohne gespeicherte Zusammenfassung gibt es keine Benachrichtigung mit ihr");
}

async function erwarteNachgeholt(srv, name) {
  const ergebnis = await ergebnisVon(srv, name);
  assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG, "get_call_result zeigt die nachgeholte Zusammenfassung");
  assert.equal(ergebnis.result_pending, false);
  const stand = await standVon(srv, name);
  assert.equal(stand.zeilen, 0, "nach der nachgeholten Zusammenfassung liegt kein Transkript mehr in Hermes");
  assert.equal(stand.aufgaben, 1, "die Aufgabe aus der Zusammenfassung steht genau einmal im Posteingang");
}

test("#8555 K4.1: scheitert die Zusammenfassung beim Abschluss, bleibt das Transkript, und ein Minutenlauf nach mehr als 2 min holt sie genau einmal nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "fehler";
  const srv = await starte({ anrufe: [laufenderAnruf("k41")] });
  try {
    await beende(srv, "k41");
    await warteAufGescheiterteZusammenfassung(t, srv, "k41");
    await erwarteTranskriptBleibt(srv, "k41");

    modell.art = "ok";
    await endeVorMehrAlsZweiMinuten(srv, "k41");
    await geschlossenNachLauf(t, srv, "k41");
    await erwarteNachgeholt(srv, "k41");

    await einLaufIstDurch(t, srv);
    assert.equal((await meldungenMit(srv, "k41", ZUSAMMENFASSUNG)).length, 1, "die Benachrichtigung mit der Zusammenfassung erscheint genau einmal");
    assert.equal(modellAnfragenFuer("k41"), 2, "ein gescheiterter und ein gelungener Modellaufruf, kein weiterer nach dem Erfolg");
  } finally {
    modell.art = "ok";
    await srv.stop();
  }
});

test("#8555 K4.2: scheitert die Zusammenfassung und endet danach der Prozess, holt der Minutenlauf des neu gestarteten Hermes sie nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "fehler";
  const srv = await starte({ anrufe: [laufenderAnruf("k42")] });
  let neu = null;
  try {
    await beende(srv, "k42");
    await warteAufGescheiterteZusammenfassung(t, srv, "k42");
    neu = await srv.neustart();
    await erwarteTranskriptBleibt(neu, "k42");

    modell.art = "ok";
    await endeVorMehrAlsZweiMinuten(neu, "k42");
    await geschlossenNachLauf(t, neu, "k42");
    await erwarteNachgeholt(neu, "k42");
    await einLaufIstDurch(t, neu);
    assert.equal((await meldungenMit(neu, "k42", ZUSAMMENFASSUNG)).length, 1, "die Benachrichtigung mit der Zusammenfassung erscheint genau einmal");
  } finally {
    modell.art = "ok";
    await (neu ?? srv).stop();
  }
});

test("#8555 K4.3: ausgehender ElevenLabs-Anruf mit gespeicherter Kurzfassung, die eigene Zusammenfassung scheitert -> Transkript bleibt, Ergebnis ausstehend, keine Meldung mit der Kurzfassung; der Lauf ersetzt sie", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "fehler";
  const srv = await starte({ anrufe: [laufenderElAnruf("k43")], numbers: [EL_NUMMER] });
  try {
    await beende(srv, "k43");
    await warteAufGescheiterteZusammenfassung(t, srv, "k43");
    await erwarteTranskriptBleibt(srv, "k43");
    assert.equal((await ergebnisVon(srv, "k43")).result_pending, true, "die Kurzfassung ist kein fertiges Ergebnis");
    assert.deepEqual(await meldungenMit(srv, "k43", KURZFASSUNG), [], "keine Benachrichtigung trägt die Kurzfassung als Zusammenfassung");

    modell.art = "ok";
    await endeVorMehrAlsZweiMinuten(srv, "k43");
    await geschlossenNachLauf(t, srv, "k43");
    await erwarteNachgeholt(srv, "k43");
    assert.equal((await standVon(srv, "k43")).summary, ZUSAMMENFASSUNG, "die eigene Zusammenfassung ersetzt die Kurzfassung");
    assert.deepEqual(await meldungenMit(srv, "k43", KURZFASSUNG), [], "auch nach dem Nachholen trägt keine Benachrichtigung die Kurzfassung");
    assert.equal((await meldungenMit(srv, "k43", ZUSAMMENFASSUNG)).length, 1);
  } finally {
    modell.art = "ok";
    await srv.stop();
  }
});

test("#8555 K4.4: läuft der Zusammenfassungsversuch des Abschlusses noch, startet der Minutenlauf keinen zweiten; es bleibt ein Modellaufruf und eine Aufgabe", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "haengt";
  const srv = await starte({ anrufe: [laufenderAnruf("k44")] });
  let ende = null;
  try {
    ende = beendeUeberStatus(srv, "k44");
    await srv.warteBis(t, () => modellAnfragenFuer("k44") === 1, [modell.ereignisse]);
    await endeVorMehrAlsZweiMinuten(srv, "k44");

    await einLaufIstDurch(t, srv);
    await einLaufIstDurch(t, srv);
    assert.equal(modellAnfragenFuer("k44"), 1, "solange der erste Versuch läuft, startet der Lauf keinen weiteren Modellaufruf");

    gibGehalteneFrei();
    assert.equal((await ende).status, HTTP_OK);
    await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId("k44")));
    await einLaufIstDurch(t, srv);
    assert.equal(modellAnfragenFuer("k44"), 1, "über den ganzen Anruf gibt es genau einen Modellaufruf");
    await erwarteNachgeholt(srv, "k44");
    assert.equal((await meldungenMit(srv, "k44", ZUSAMMENFASSUNG)).length, 1, "die Benachrichtigung mit der Zusammenfassung erscheint genau einmal");
  } finally {
    gibGehalteneFrei();
    await ende?.catch(() => undefined);
    await srv.stop();
  }
});

test("#8555 K4.5: ist die Frist von 24 Stunden erreicht, löscht der Lauf das Transkript ohne weiteren Zusammenfassungsversuch", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "ok";
  const srv = await starte();
  try {
    await beendetOhneAbschluss(srv, "k45", { endeVorMs: UEBER_24_STUNDEN_MS });
    await geschlossenNachLauf(t, srv, "k45");
    const stand = await standVon(srv, "k45");
    assert.equal(stand.zeilen, 0);
    assert.equal(stand.summary, null, "nach 24 Stunden wird nicht mehr zusammengefasst");
    assert.equal(modellAnfragenFuer("k45"), 0, "nach 24 Stunden ruft der Lauf das Modell für diesen Anruf nicht auf");
  } finally {
    await srv.stop();
  }
});

test("#8555 K4.6: ein abgeschlossener Anruf, dessen Abschluss nie lief, bekommt vom Minutenlauf Zusammenfassung, Aufgabe und Benachrichtigung, und sein Transkript ist weg", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "ok";
  const srv = await starte();
  try {
    await beendetOhneAbschluss(srv, "k46");
    await geschlossenNachLauf(t, srv, "k46");
    await erwarteNachgeholt(srv, "k46");
    assert.equal(modellAnfragenFuer("k46"), 1);
    assert.equal((await meldungenMit(srv, "k46", ZUSAMMENFASSUNG)).length, 1, "die Benachrichtigung mit der Zusammenfassung erscheint genau einmal");
  } finally {
    await srv.stop();
  }
});

test("#8555 K4.6: ein gescheiterter Anruf, dessen Abschluss nie lief, wird vom Minutenlauf ohne Zusammenfassung geschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  modell.art = "ok";
  const srv = await starte();
  try {
    await beendetOhneAbschluss(srv, "k46_failed", { status: "failed" });
    await geschlossenNachLauf(t, srv, "k46_failed");
    const stand = await standVon(srv, "k46_failed");
    assert.equal(stand.zeilen, 0);
    assert.equal(stand.summary, null, "ein nicht abgeschlossener Anruf wird nicht zusammengefasst");
    assert.equal(modellAnfragenFuer("k46_failed"), 0);
  } finally {
    await srv.stop();
  }
});
