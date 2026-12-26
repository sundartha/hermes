import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import test from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_UMGESETZT = 501;
const NACHRICHTEN_PFAD = "/v1/messages";
const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const STATUS_PFAD = "/status";
const AUFRUFE = 100;
const STANDARD_FEHLERQUOTE = 2;
const HALBE_FEHLERQUOTE = 50;
const VOLL_AUSGELASTET_PROZENT = 100;
const FEHLER_HALB_MINDESTENS = 30;
const FEHLER_HALB_HOECHSTENS = 70;
const TELNYX_WARTEZEIT_MS = 300;
const GEHALTENE_WARTEZEIT_MS = 600_000;
const STANDARD_GESPRAECH_MS = 50_000;
const RUECKFRAGE_ANTEIL_PROZENT = 10;
const GESPRAECH_MS = 2000;
const GLEICHZEITIGE_ANRUFE = 20;
const MITTEL_MINDESTENS_MS = 1500;
const MITTEL_HOECHSTENS_MS = 2500;
const STREUUNG_MINDESTENS_MS = 500;
const MESS_STUFE_MS = 50;
const MESS_STUFEN = 80;
const UNBEKANNT_HOECHSTENS = 100;
const PFAD_HOECHSTENS = 200;
const VERSCHIEDENE_UNBEKANNTE = 150;
const AGENT_ID = "agent_ersatz_betrieb";
const VON = "+4930555000302";
const ZIEL = "+4915112340778";
const BINDUNGS_TOKEN = "bindung-ersatz-betrieb";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const RUECKFRAGE_PFAD = "/webhooks/elevenlabs/consult";

const NACHRICHT = JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "Hallo" }] });

const zweiRunden = () => new Promise((weiter) => setImmediate(() => setImmediate(weiter)));

function frageClaude(ersatz) {
  return ersatz.hole(NACHRICHTEN_PFAD, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "erfunden" }, body: NACHRICHT });
}

const aktionsPfad = (callId) => `/v2/calls/cc_callee_${callId}/actions/playback_start`;

function steuereTelnyx(ersatz, callId, optionen = {}) {
  return ersatz.hole(aktionsPfad(callId), { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: "{}", ...optionen });
}

async function zaehleAntworten(anfrage) {
  const stati = [];
  for (let nummer = 0; nummer < AUFRUFE; nummer += 1) {
    const antwort = await anfrage();
    await antwort.arrayBuffer();
    stati.push(antwort.status);
  }
  return { fehler: stati.filter((status) => status === HTTP_FEHLER).length, erfolg: stati.filter((status) => status >= HTTP_OK && status < 300).length, stati };
}

test("ERSATZ-STATUS-1: GET /status nennt cpu, offeneAnfragen und fehlerquote als Zahlen und die wirksame Gespraechsdauer gespraechMs", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const status = await ersatz.status();
  assert.ok(Number.isFinite(status.cpu) && status.cpu >= 0, `/status nennt cpu als Zahl, bekam ${JSON.stringify(status)}`);
  assert.ok(Number.isInteger(status.offeneAnfragen) && status.offeneAnfragen >= 0, `/status nennt offeneAnfragen als ganze Zahl, bekam ${JSON.stringify(status)}`);
  assert.equal(status.fehlerquote, 0, "mit ERSATZ_FEHLERQUOTE=0 zeigt /status fehlerquote 0");
  assert.equal(status.gespraechMs, STANDARD_GESPRAECH_MS, `ohne ERSATZ_GESPRAECH_MS zeigt /status gespraechMs ${STANDARD_GESPRAECH_MS}`);
  assert.deepEqual(status.unbekanntePfade, []);
  const mitDauer = await starteErsatz(t, { ERSATZ_GESPRAECH_MS: String(GESPRAECH_MS) });
  assert.equal((await mitDauer.status()).gespraechMs, GESPRAECH_MS, `mit ERSATZ_GESPRAECH_MS=${GESPRAECH_MS} zeigt /status gespraechMs ${GESPRAECH_MS}`);
});

test("ERSATZ-STATUS-3: GET /status nennt den wirksamen Rueckfrage-Anteil rueckfrageAnteil in Prozent, ohne Einstellung 0, mit ERSATZ_RUECKFRAGE_ANTEIL=10 genau 10", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ohne = await starteErsatz(t, { ERSATZ_RUECKFRAGE_ANTEIL: undefined });
  const ohneStatus = await ohne.status();
  assert.equal(ohneStatus.rueckfrageAnteil, 0, `ohne ERSATZ_RUECKFRAGE_ANTEIL zeigt /status rueckfrageAnteil 0, bekam ${JSON.stringify(ohneStatus)}`);
  const mit = await starteErsatz(t, { ERSATZ_RUECKFRAGE_ANTEIL: String(RUECKFRAGE_ANTEIL_PROZENT) });
  const mitStatus = await mit.status();
  assert.equal(mitStatus.rueckfrageAnteil, RUECKFRAGE_ANTEIL_PROZENT, `mit ERSATZ_RUECKFRAGE_ANTEIL=${RUECKFRAGE_ANTEIL_PROZENT} zeigt /status rueckfrageAnteil ${RUECKFRAGE_ANTEIL_PROZENT}, bekam ${JSON.stringify(mitStatus)}`);
  assert.ok(Number.isFinite(mitStatus.cpu), "die bisherigen Felder bleiben");
});

async function gemesseneCpu(ersatz) {
  let zuletzt = await ersatz.status();
  while (zuletzt.cpu === 0) {
    await zweiRunden();
    zuletzt = await ersatz.status();
  }
  return zuletzt.cpu;
}

test("ERSATZ-CPU-1: mit RENDER_CPU_COUNT=0.5 nennt GET /status cpuAnzahl 0.5, also die CPU, die Render dem Dienst wirklich gibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { RENDER_CPU_COUNT: "0.5" });
  const status = await ersatz.status();
  assert.equal(status.cpuAnzahl, 0.5, `mit RENDER_CPU_COUNT=0.5 zeigt /status cpuAnzahl 0.5, bekam ${JSON.stringify(status)}`);
});

test("ERSATZ-CPU-2: cpu ist der Anteil an der CPU aus RENDER_CPU_COUNT, ein Tausendstel Kern ist schon durch die Statusabfragen weit ueber 100 Prozent ausgelastet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { RENDER_CPU_COUNT: "0.001" });
  const cpu = await gemesseneCpu(ersatz);
  assert.ok(cpu > VOLL_AUSGELASTET_PROZENT, `gemessen am Tausendstel Kern liegt cpu ueber ${VOLL_AUSGELASTET_PROZENT}, bekam ${cpu}; ein kleiner Wert heisst, der Ersatz rechnet mit den Kernen des Rechners und meldet sich nie als ausgelastet`);
});

for (const [fall, wert] of [["fehlt", undefined], ["leer ist", ""], ["0 ist", "0"], ["negativ ist", "-1"], ["keine Zahl ist", "viele"]]) {
  test(`ERSATZ-CPU-3: wenn RENDER_CPU_COUNT ${fall}, startet der Ersatz und rechnet cpu mit den Kernen des Rechners`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const ersatz = await starteErsatz(t, { RENDER_CPU_COUNT: wert });
    const status = await ersatz.status();
    assert.equal(status.cpuAnzahl, availableParallelism(), `/status zeigt als cpuAnzahl die Kerne des Rechners, bekam ${JSON.stringify(status)}`);
    const cpu = await gemesseneCpu(ersatz);
    assert.ok(Number.isFinite(cpu) && cpu > 0 && cpu <= VOLL_AUSGELASTET_PROZENT, `cpu bleibt ein Anteil zwischen 0 und ${VOLL_AUSGELASTET_PROZENT} Prozent, bekam ${cpu}`);
  });
}

async function offeneAnfragenBis(ersatz, erwartet) {
  let zuletzt = await ersatz.status();
  while (zuletzt.offeneAnfragen !== erwartet) {
    await zweiRunden();
    zuletzt = await ersatz.status();
  }
  return zuletzt.offeneAnfragen;
}

test("ERSATZ-STATUS-2: eine gehaltene Anfrage zaehlt in offeneAnfragen, nach ihrem Abbruch genau einmal nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { ERSATZ_WARTEZEIT_MS_TELNYX: String(GEHALTENE_WARTEZEIT_MS) });
  const ruhe = (await ersatz.status()).offeneAnfragen;
  assert.ok(Number.isInteger(ruhe), `/status nennt offeneAnfragen als ganze Zahl, bekam ${ruhe}`);
  const abbruch = new AbortController();
  const gehalten = steuereTelnyx(ersatz, "gehalten", { signal: abbruch.signal }).catch(() => null);
  assert.equal(await offeneAnfragenBis(ersatz, ruhe + 1), ruhe + 1, "waehrend die Telnyx-Anfrage gehalten wird, zeigt /status eine offene Anfrage mehr");
  abbruch.abort();
  await gehalten;
  assert.equal(await offeneAnfragenBis(ersatz, ruhe), ruhe, "nach dem Abbruch der gehaltenen Anfrage zeigt /status wieder den Ruhewert");
  const claude = await frageClaude(ersatz);
  await claude.arrayBuffer();
  assert.equal(claude.status, HTTP_OK);
  assert.equal((await ersatz.status()).offeneAnfragen, ruhe, "eine abgebrochene und eine fertige Anfrage senken offeneAnfragen je genau einmal, nie unter den Ruhewert");
});

test("ERSATZ-FEHLERQUOTE-1: ohne ERSATZ_FEHLERQUOTE ist die wirksame Fehlerquote 2, mit 50 ist sie 50", { timeout: ZEITGRENZE_MS }, async (t) => {
  const standard = await starteErsatz(t, { ERSATZ_FEHLERQUOTE: undefined });
  assert.equal((await standard.status()).fehlerquote, STANDARD_FEHLERQUOTE, `ohne ERSATZ_FEHLERQUOTE zeigt /status fehlerquote ${STANDARD_FEHLERQUOTE}`);
  const halb = await starteErsatz(t, { ERSATZ_FEHLERQUOTE: String(HALBE_FEHLERQUOTE) });
  assert.equal((await halb.status()).fehlerquote, HALBE_FEHLERQUOTE, `mit ERSATZ_FEHLERQUOTE=${HALBE_FEHLERQUOTE} zeigt /status fehlerquote ${HALBE_FEHLERQUOTE}`);
});

test("ERSATZ-FEHLERQUOTE-2: mit ERSATZ_FEHLERQUOTE=50 antworten von 100 Aufrufen an einen bekannten Pfad zwischen 30 und 70 mit 500, mit 0 alle erfolgreich", { timeout: ZEITGRENZE_MS }, async (t) => {
  const halb = await starteErsatz(t, { ERSATZ_FEHLERQUOTE: String(HALBE_FEHLERQUOTE) });
  const { fehler, erfolg, stati } = await zaehleAntworten(() => frageClaude(halb));
  assert.ok(fehler >= FEHLER_HALB_MINDESTENS && fehler <= FEHLER_HALB_HOECHSTENS, `mit Fehlerquote ${HALBE_FEHLERQUOTE} antworten zwischen ${FEHLER_HALB_MINDESTENS} und ${FEHLER_HALB_HOECHSTENS} von ${AUFRUFE} mit 500, bekam ${fehler}`);
  assert.equal(fehler + erfolg, AUFRUFE, `jeder Aufruf antwortet 500 oder erfolgreich, bekam ${JSON.stringify(stati)}`);
  const ohne = await starteErsatz(t, { ERSATZ_FEHLERQUOTE: "0" });
  const ohneFehler = await zaehleAntworten(() => frageClaude(ohne));
  assert.equal(ohneFehler.erfolg, AUFRUFE, `mit Fehlerquote 0 antworten alle ${AUFRUFE} Aufrufe erfolgreich, bekam ${JSON.stringify(ohneFehler.stati)}`);
});

test("ERSATZ-FEHLERQUOTE-3: mit ERSATZ_FEHLERQUOTE=100 scheitern alle Aufrufe mit 500, /status und /ersatz/* antworten weiter 200, ein fehlender Zugang bleibt 401", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { ERSATZ_FEHLERQUOTE: "100" });
  const { fehler, stati } = await zaehleAntworten(() => frageClaude(ersatz));
  assert.equal(fehler, AUFRUFE, `mit Fehlerquote 100 scheitern alle ${AUFRUFE} Aufrufe mit 500, bekam ${JSON.stringify(stati)}`);
  const gescheitert = await frageClaude(ersatz);
  assert.match(gescheitert.headers.get("content-type") ?? "", /application\/json/, "der Fehler kommt als JSON");
  assert.notEqual(await gescheitert.json().catch(() => null), null, "der Fehlerkoerper ist lesbares JSON");
  for (const pfad of [STATUS_PFAD, SCHLUESSEL_PFAD]) {
    const antwort = await ersatz.hole(pfad);
    await antwort.arrayBuffer();
    assert.equal(antwort.status, HTTP_OK, `${pfad} ist von der Fehlerquote ausgenommen und antwortet 200`);
  }
  for (const [fall, kopf] of [["ohne Bearer", {}], ["mit falschem Bearer", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
    const antwort = await ersatz.hole(aktionsPfad("fehlerquote"), { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: "{}" });
    await antwort.arrayBuffer();
    assert.equal(antwort.status, HTTP_NICHT_BERECHTIGT, `ein Telnyx-Aufruf ${fall} antwortet auch mit Fehlerquote 100 mit 401`);
  }
});

async function antwortMitFrist(fristMs, anfrage) {
  const frist = AbortSignal.timeout(fristMs);
  const antwort = await anfrage();
  await antwort.arrayBuffer();
  await zweiRunden();
  return { status: antwort.status, fristVorbei: frist.aborted };
}

test("ERSATZ-WARTEZEIT-1: mit ERSATZ_WARTEZEIT_MS_TELNYX=300 braucht ein Telnyx-Pfad mindestens 300 ms, Anthropic und /ersatz/telnyx-schluessel antworten vorher", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { ERSATZ_WARTEZEIT_MS_TELNYX: String(TELNYX_WARTEZEIT_MS) });
  const reihenfolge = [];
  const merke = (name, versprechen) =>
    versprechen.then((ergebnis) => {
      reihenfolge.push(name);
      return ergebnis;
    });
  const [telnyx] = await Promise.all([
    merke("telnyx", antwortMitFrist(TELNYX_WARTEZEIT_MS, () => steuereTelnyx(ersatz, "wartezeit"))),
    merke("anthropic", antwortMitFrist(0, () => frageClaude(ersatz))),
    merke("schluessel", antwortMitFrist(0, () => ersatz.hole(SCHLUESSEL_PFAD))),
    merke("status", antwortMitFrist(0, () => ersatz.hole(STATUS_PFAD))),
  ]);
  assert.equal(telnyx.status, HTTP_OK, "der Telnyx-Pfad antwortet trotz Wartezeit 200");
  assert.equal(telnyx.fristVorbei, true, `der Telnyx-Pfad antwortet erst nach mindestens ${TELNYX_WARTEZEIT_MS} ms`);
  assert.equal(reihenfolge.at(-1), "telnyx", `Anthropic ohne eigene Einstellung, /ersatz/telnyx-schluessel und /status antworten vor dem Telnyx-Pfad, also unter ${TELNYX_WARTEZEIT_MS} ms; Reihenfolge ${JSON.stringify(reihenfolge)}`);
});

test("ERSATZ-UNBEKANNT-1: ein unbekannter Pfad ueber 200 Zeichen steht abgeschnitten auf 200 Zeichen in unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const langerPfad = `/${"x".repeat(PFAD_HOECHSTENS * 2)}`;
  const antwort = await ersatz.hole(langerPfad);
  await antwort.arrayBuffer();
  assert.equal(antwort.status, HTTP_NICHT_UMGESETZT);
  const [eintrag, ...rest] = (await ersatz.status()).unbekanntePfade;
  assert.deepEqual(rest, []);
  assert.deepEqual(eintrag, { methode: "GET", pfad: langerPfad.slice(0, PFAD_HOECHSTENS), anzahl: 1 }, `der Pfad steht mit hoechstens ${PFAD_HOECHSTENS} Zeichen in /status`);
});

test("ERSATZ-UNBEKANNT-2: nach 150 verschiedenen unbekannten Pfaden antworten alle 501, die Liste hat 100 Eintraege plus den Sammeleintrag mit anzahl 50", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const pfade = Array.from({ length: VERSCHIEDENE_UNBEKANNTE }, (leer, nummer) => `/scanner/pfad-${nummer}`);
  for (const pfad of pfade) {
    const antwort = await ersatz.hole(pfad);
    await antwort.arrayBuffer();
    assert.equal(antwort.status, HTTP_NICHT_UMGESETZT, `GET ${pfad} antwortet 501`);
  }
  const liste = (await ersatz.status()).unbekanntePfade;
  assert.equal(liste.length, UNBEKANNT_HOECHSTENS + 1, `unbekanntePfade hat ${UNBEKANNT_HOECHSTENS} Eintraege plus den Sammeleintrag, bekam ${liste.length}`);
  const sammel = liste.find((eintrag) => eintrag.pfad === "(weitere)");
  assert.deepEqual(sammel, { methode: "*", pfad: "(weitere)", anzahl: VERSCHIEDENE_UNBEKANNTE - UNBEKANNT_HOECHSTENS }, "jeder weitere unbekannte Pfad zaehlt im Sammeleintrag");
  const einzeln = liste.filter((eintrag) => eintrag !== sammel);
  assert.deepEqual(einzeln, pfade.slice(0, UNBEKANNT_HOECHSTENS).map((pfad) => ({ methode: "GET", pfad, anzahl: 1 })), "die ersten 100 verschiedenen Pfade stehen einzeln in der Liste");
});

function starteMesslatte() {
  const fristen = Array.from({ length: MESS_STUFEN }, (leer, stufe) => AbortSignal.timeout((stufe + 1) * MESS_STUFE_MS));
  return () => fristen.filter((frist) => frist.aborted).length * MESS_STUFE_MS;
}

async function starteDauerMessung(t) {
  const dauern = new Map();
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === INIT_PFAD) dauern.set(meldung.daten.conversation_id, { lies: starteMesslatte(), ms: null });
    if (meldung.ereignis === "call.hangup") {
      const callId = meldung.bein.replace(/^cc_(callee|el)_/, "");
      const eintrag = dauern.get(`conv_${callId}`);
      if (eintrag) setImmediate(() => setImmediate(() => (eintrag.ms = eintrag.lies())));
    }
    antworteMit(antwort, HTTP_OK, meldung.pfad === INIT_PFAD ? { type: "conversation_initiation_client_data", dynamic_variables: {} } : {});
  });
  return { empfaenger, dauern };
}

async function fuehreAnrufDurch(t, { ersatz, empfaenger, dauern }, callId) {
  const quellen = [empfaenger.quelle];
  const bein = `cc_callee_${callId}`;
  await waehleAngerufenen(ersatz, { callId, von: VON, ziel: ZIEL });
  await warteBis(t, { quellen }, () => empfaenger.meldungen().some((meldung) => meldung.ereignis === "call.answered" && meldung.bein === bein));
  await waehleElBein(ersatz, { callId, von: VON, agentId: AGENT_ID, token: BINDUNGS_TOKEN });
  await warteBis(t, { quellen }, () => empfaenger.meldungen().some((meldung) => meldung.ereignis === "call.hangup" && meldung.bein === bein));
  await zweiRunden();
  return dauern.get(`conv_${callId}`)?.ms;
}

test("ERSATZ-GESPRAECH-2: mit ERSATZ_GESPRAECH_MS=2000 liegt die mittlere Dauer von Bindung bis call.hangup ueber 20 gleichzeitige Anrufe zwischen 1500 und 2500 ms und streut", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { empfaenger, dauern } = await starteDauerMessung(t);
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url, ELEVENLABS_AGENT_ID: AGENT_ID, ERSATZ_GESPRAECH_MS: String(GESPRAECH_MS) });
  const kennungen = Array.from({ length: GLEICHZEITIGE_ANRUFE }, (leer, nummer) => `streuung${nummer}`);
  const gemessen = await Promise.all(kennungen.map((callId) => fuehreAnrufDurch(t, { ersatz, empfaenger, dauern }, callId)));
  assert.ok(gemessen.every(Number.isFinite), `fuer jeden der ${GLEICHZEITIGE_ANRUFE} Anrufe kamen Bindung und call.hangup, gemessen ${JSON.stringify(gemessen)}`);
  const mittel = gemessen.reduce((summe, dauer) => summe + dauer, 0) / gemessen.length;
  assert.ok(mittel >= MITTEL_MINDESTENS_MS && mittel <= MITTEL_HOECHSTENS_MS, `die mittlere Gespraechsdauer liegt zwischen ${MITTEL_MINDESTENS_MS} und ${MITTEL_HOECHSTENS_MS} ms, gemessen ${mittel} ms aus ${JSON.stringify(gemessen)}`);
  const spanne = Math.max(...gemessen) - Math.min(...gemessen);
  assert.ok(spanne >= STREUUNG_MINDESTENS_MS, `die Gespraechsdauern streuen und sind nicht alle gleich (Spanne mindestens ${STREUUNG_MINDESTENS_MS} ms), gemessen ${JSON.stringify(gemessen)}`);
  assert.deepEqual(empfaenger.meldungen().filter((meldung) => meldung.pfad === RUECKFRAGE_PFAD), [], "ohne ERSATZ_RUECKFRAGE_ANTEIL schickt der Ersatz keine Rueckfrage");
});
