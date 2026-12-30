import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_MANDANTEN_TOKEN, ERSATZ_WERKZEUG_TOKEN, ERSATZ_ZUGANG_FALSCH, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_FEHLER = 500;
const EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";
const NACHRICHTEN_PFAD = "/v1/messages";
const EINGEHEND_PFAD = "/ersatz/eingehend";
const EINGANG_PFAD = "/voice/incoming";
const ANRUF_ENDE_PFAD = "/voice/status";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const RUECKFRAGE_PFAD = "/webhooks/elevenlabs/consult";
const AGENT_ID = "agent_ersatz_einstellungen";
const MANDANTEN_NUMMER = "+4930555000311";
const ZIEL = "+4915112340791";
const BINDUNGS_TOKEN = "bindung-einstellungen";
const COMMIT = "abc123";

const KURZ_MS = 100;
const KUERZESTES_MS = 1;
const HOECHSTE_DAUER_MS = 7_200_000;
const DEUTLICH_VOR_DEM_STARTWERT_MS = 20_000;
const STARTWERTE = Object.freeze({ fehlerquote: 0, rueckfrageAnteil: 0, gespraechMs: 50_000, wartezeiten: "aus", stripeGrenzen: "aus" });
const AUSGANGSWERTE = Object.freeze({ fehlerquote: 25, rueckfrageAnteil: 10, gespraechMs: 2000, wartezeiten: "echt", stripeGrenzen: "echt" });

const NACHRICHT = JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "Hallo" }] });

const texml =
  `<Response><Dial><Sip statusCallback="https://hermes.example/voice/el-bein">` +
  `sip:${MANDANTEN_NUMMER}@sip.rtc.elevenlabs.io?X-Hermes-Call-Binding=${BINDUNGS_TOKEN}</Sip></Dial></Response>`;

const nurWerte = ({ fehlerquote, rueckfrageAnteil, gespraechMs, wartezeiten, stripeGrenzen }) => ({ fehlerquote, rueckfrageAnteil, gespraechMs, wartezeiten, stripeGrenzen });
const werteImStatus = async (ersatz) => nurWerte(await ersatz.status());

async function schicke(ersatz, koerper, kopf = ZUGANGS_KOPF) {
  const body = typeof koerper === "string" ? koerper : JSON.stringify(koerper);
  const antwort = await ersatz.hole(EINSTELLUNGEN_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body });
  return { status: antwort.status, text: await antwort.text() };
}

async function stelleEin(ersatz, werte) {
  const { status, text } = await schicke(ersatz, werte);
  assert.equal(status, HTTP_OK, `POST ${EINSTELLUNGEN_PFAD} nimmt ${JSON.stringify(werte)} an, bekam ${status} ${text}`);
  return nurWerte(JSON.parse(text));
}

async function frageClaude(ersatz) {
  const antwort = await ersatz.hole(NACHRICHTEN_PFAD, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "erfunden" }, body: NACHRICHT });
  await antwort.arrayBuffer();
  return antwort.status;
}

for (const [fall, umgebung] of [
  ["ohne Angaben in der Umgebung", {}],
  ["auch wenn in der Umgebung noch alte Handwerte stehen", { ERSATZ_FEHLERQUOTE: "50", ERSATZ_RUECKFRAGE_ANTEIL: "10", ERSATZ_GESPRAECH_MS: "2000" }],
  ["auch wenn in der Umgebung noch unbrauchbare Handwerte stehen", { ERSATZ_FEHLERQUOTE: "abc", ERSATZ_RUECKFRAGE_ANTEIL: "101", ERSATZ_GESPRAECH_MS: "0" }],
]) {
  test(`Ersatz-Server: startet ohne erfundene Fehler, ohne Rueckfragen, ohne Wartezeiten, ohne die Grenzen von Stripe und mit 50 Sekunden Gespraechsdauer, ${fall}`, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatz(t, umgebung);
    assert.deepEqual(await werteImStatus(ersatz), STARTWERTE, "/status nennt nach dem Start die festen Werte");
  });
}

test("Ersatz-Server: eine gesetzte Fehlerquote gilt ab der naechsten Anfrage und laesst sich auch bei 100 % Fehlern wieder zuruecknehmen", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  assert.equal(await frageClaude(ersatz), HTTP_OK, "vor der Aenderung antwortet der Ersatz-Server ohne erfundene Fehler");
  for (const [fehlerquote, erwartet] of [[100, HTTP_FEHLER], [0, HTTP_OK]]) {
    const gemeldet = await stelleEin(ersatz, { fehlerquote });
    assert.equal(gemeldet.fehlerquote, fehlerquote, "die Antwort nennt die gesetzte Fehlerquote");
    assert.deepEqual(gemeldet, await werteImStatus(ersatz), "die Antwort nennt dieselben wirksamen Werte wie /status");
    assert.equal(await frageClaude(ersatz), erwartet, `mit Fehlerquote ${fehlerquote} antwortet die naechste Anfrage an ${NACHRICHTEN_PFAD} mit ${erwartet}`);
  }
});

test("Ersatz-Server: jede Einstellung laesst sich einzeln aendern, ohne die anderen zu verstellen, oder alle zusammen, bis an die erlaubten Raender", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  let erwartet = { ...AUSGANGSWERTE };
  const aenderungen = [
    AUSGANGSWERTE,
    { fehlerquote: 100 },
    { rueckfrageAnteil: 100 },
    { gespraechMs: HOECHSTE_DAUER_MS },
    { fehlerquote: 0 },
    { rueckfrageAnteil: 0 },
    { gespraechMs: KUERZESTES_MS },
    { wartezeiten: "aus" },
    { wartezeiten: "echt" },
    { stripeGrenzen: "aus" },
    { stripeGrenzen: "echt" },
  ];
  for (const aenderung of aenderungen) {
    erwartet = { ...erwartet, ...aenderung };
    assert.deepEqual(await stelleEin(ersatz, aenderung), erwartet, `die Antwort auf ${JSON.stringify(aenderung)} nennt alle wirksamen Werte`);
    assert.deepEqual(await werteImStatus(ersatz), erwartet, `/status zeigt nach ${JSON.stringify(aenderung)} die wirksamen Werte`);
  }
});

async function starteWelt(t) {
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === EINGANG_PFAD) {
      antwort.writeHead(HTTP_OK, { "content-type": "text/xml" });
      return antwort.end(texml);
    }
    if (meldung.pfad === INIT_PFAD) return antworteMit(antwort, HTTP_OK, { type: "conversation_initiation_client_data", dynamic_variables: { tenant_token: ERSATZ_MANDANTEN_TOKEN } });
    return antworteMit(antwort, HTTP_OK);
  });
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url, ELEVENLABS_AGENT_ID: AGENT_ID, ELEVENLABS_TOOL_TOKEN: ERSATZ_WERKZEUG_TOKEN });
  return { t, empfaenger, ersatz };
}

const warteAufMeldung = ({ t, empfaenger }, passt) => warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().find(passt));

async function waehleOhneElBein(welt, callId) {
  const bein = `cc_callee_${callId}`;
  await waehleAngerufenen(welt.ersatz, { callId, von: MANDANTEN_NUMMER, ziel: ZIEL });
  await warteAufMeldung(welt, (meldung) => meldung.ereignis === "call.answered" && meldung.bein === bein);
  return { konversation: `conv_${callId}`, istEnde: (meldung) => meldung.ereignis === "call.hangup" && meldung.bein === bein };
}

async function beginneAusgehend(welt, callId) {
  const anruf = await waehleOhneElBein(welt, callId);
  await waehleElBein(welt.ersatz, { callId, von: MANDANTEN_NUMMER, agentId: AGENT_ID, token: BINDUNGS_TOKEN });
  return anruf;
}

async function beginneEingehend({ ersatz }) {
  const antwort = await ersatz.hole(EINGEHEND_PFAD, { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: JSON.stringify({ from: ZIEL, to: MANDANTEN_NUMMER }) });
  assert.equal(antwort.status, HTTP_OK, `POST ${EINGEHEND_PFAD} startet den eingehenden Anruf`);
  const { data } = await antwort.json();
  return { konversation: `conv_in_${data.call_sid}`, istEnde: (meldung) => meldung.pfad === ANRUF_ENDE_PFAD && meldung.formular?.CallSid === data.call_sid };
}

async function erwarteBaldigesEnde({ t, empfaenger }, anruf, fall) {
  const frist = AbortSignal.timeout(DEUTLICH_VOR_DEM_STARTWERT_MS);
  const mitFrist = { signal: AbortSignal.any([frist, t.signal]) };
  const istBeendet = () => empfaenger.meldungen().some(anruf.istEnde);
  try {
    await warteBis(mitFrist, { quellen: [empfaenger.quelle] }, istBeendet);
  } catch (fehler) {
    assert.fail(`${fall}: der Anruf endet nicht innerhalb von ${DEUTLICH_VOR_DEM_STARTWERT_MS} ms, obwohl ${KURZ_MS} ms Gespraechsdauer gesetzt sind (${fehler.message})`);
  }
}

async function gespraechsStatus({ ersatz }, { konversation }) {
  const antwort = await ersatz.hole(`/v1/convai/conversations/${konversation}`, { headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
  return (await antwort.json()).status;
}

for (const [richtung, beginne] of [["ausgehend", beginneAusgehend], ["eingehend", beginneEingehend]]) {
  test(`Ersatz-Server, Anruf ${richtung}: eine gesetzte Gespraechsdauer gilt fuer danach begonnene Anrufe, ein laufendes Gespraech behaelt seine`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);
    const laufend = await beginne(welt, "vorher");
    await warteAufMeldung(welt, (meldung) => meldung.pfad === INIT_PFAD && meldung.daten?.conversation_id === laufend.konversation);
    await stelleEin(welt.ersatz, { gespraechMs: KURZ_MS });
    await erwarteBaldigesEnde(welt, await beginne(welt, "danach"), `Anruf ${richtung}`);
    assert.equal(await gespraechsStatus(welt, laufend), "in-progress", "das vor der Aenderung begonnene Gespraech laeuft weiter");
  });
}

test("Ersatz-Server: waehlt Hermes das ElevenLabs-Bein nicht, richtet sich das Auflegen nach der gesetzten Gespraechsdauer", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t);
  await stelleEin(welt.ersatz, { gespraechMs: KURZ_MS });
  await erwarteBaldigesEnde(welt, await waehleOhneElBein(welt, "ohneelbein"), "Anruf ohne ElevenLabs-Bein");
});

test("Ersatz-Server: mit gesetztem Rueckfrage-Anteil 100 stellt der naechste Anruf eine Rueckfrage an Hermes, nach 0 keiner mehr", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t);
  const istRueckfrageZu = ({ konversation }) => (meldung) => meldung.pfad === RUECKFRAGE_PFAD && meldung.daten?.conversation_id === konversation;
  for (const [rueckfrageAnteil, erwartet] of [[100, 1], [0, 0]]) {
    await stelleEin(welt.ersatz, { rueckfrageAnteil, gespraechMs: KURZ_MS });
    const anruf = await beginneAusgehend(welt, `anteil${rueckfrageAnteil}`);
    await erwarteBaldigesEnde(welt, anruf, `Anruf mit Rueckfrage-Anteil ${rueckfrageAnteil}`);
    const rueckfragen = welt.empfaenger.meldungen().filter(istRueckfrageZu(anruf));
    assert.equal(rueckfragen.length, erwartet, `mit Rueckfrage-Anteil ${rueckfrageAnteil} kommen ${erwartet} Rueckfragen an ${RUECKFRAGE_PFAD}`);
  }
});

test("Ersatz-Server: ohne oder mit falschem Zugang werden Einstellungen mit 401 abgelehnt und nichts aendert sich", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  const vorher = await werteImStatus(ersatz);
  for (const [fall, kopf] of [["ohne Bearer", {}], ["mit falschem Bearer", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
    const { status } = await schicke(ersatz, AUSGANGSWERTE, kopf);
    assert.equal(status, HTTP_NICHT_BERECHTIGT, `POST ${EINSTELLUNGEN_PFAD} ${fall} antwortet 401`);
    assert.deepEqual(await werteImStatus(ersatz), vorher, `${fall} bleiben alle Werte unveraendert`);
  }
});

const UNGUELTIGE_KOERPER = Object.freeze([
  ...["fehlerquote", "rueckfrageAnteil"].flatMap((name) => ["-1", "101", '"10"', "null"].map((wert) => `{"${name}":${wert}}`)),
  ...["0", "-1", String(HOECHSTE_DAUER_MS + 1), '"100"', "null"].map((wert) => `{"gespraechMs":${wert}}`),
  ...["wartezeiten", "stripeGrenzen"].flatMap((name) => ['"an"', '""', "true", "null", "0"].map((wert) => `{"${name}":${wert}}`)),
  '{"fehlerquote":50,"wartezeiten":"an"}',
  '{"wartezeiten":"aus","fehlerquote":101}',
  '{"fehlerQuote":10}',
  '{"fehlerquote":50,"unbekannt":1}',
  '{"fehlerquote":50,"gespraechMs":0}',
  '{"gespraechMs":100,"rueckfrageAnteil":101}',
  "{}",
  "",
  '{"fehlerquote":50',
]);

test("Ersatz-Server: ungueltige oder unbekannte Einstellungen werden mit 400 abgelehnt, auch neben gueltigen, und nichts aendert sich", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await stelleEin(ersatz, AUSGANGSWERTE);
  for (const koerper of UNGUELTIGE_KOERPER) {
    const { status } = await schicke(ersatz, koerper);
    assert.equal(status, HTTP_UNGUELTIG, `POST ${EINSTELLUNGEN_PFAD} mit dem Koerper ${JSON.stringify(koerper)} antwortet 400`);
    assert.deepEqual(await werteImStatus(ersatz), AUSGANGSWERTE, `nach dem Koerper ${JSON.stringify(koerper)} gelten alle Werte unveraendert`);
  }
});

for (const [fall, umgebung, erwartet] of [
  ["nennt /status den Commit, mit dem Render ihn ausgeliefert hat", { RENDER_GIT_COMMIT: COMMIT }, COMMIT],
  ["ist der Commit in /status ausserhalb von Render leer", {}, ""],
]) {
  test(`Ersatz-Server: am laufenden Server ${fall}`, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatz(t, umgebung);
    assert.equal((await ersatz.status()).commit, erwartet, `/status nennt commit ${JSON.stringify(erwartet)}`);
  });
}
