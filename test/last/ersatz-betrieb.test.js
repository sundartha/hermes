import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import test from "node:test";

import { trifftEin } from "../../scripts/ersatz/hilfe.mjs";
import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { offeneAnfragenBis, starteErsatz, zweiRunden } from "./ersatz-starten.js";

const LAENGSTER_TEST_S = 900;
const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_UMGESETZT = 501;
const NACHRICHTEN_PFAD = "/v1/messages";
const SPRACHAUSGABE_PFAD = "/v1/text-to-speech/stimme_ersatz/stream";
const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const STATUS_PFAD = "/status";
const AUFRUFE = 100;
const VOLL_AUSGELASTET_PROZENT = 100;
const STANDARD_GESPRAECH_MS = 50_000;
const RUECKFRAGE_ANTEIL_PROZENT = 10;
const GESPRAECH_MS = 2000;
const UNBEKANNT_HOECHSTENS = 100;
const PFAD_HOECHSTENS = 200;
const VERSCHIEDENE_UNBEKANNTE = 150;

const NACHRICHT = JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "Hallo" }] });

function frageClaude(ersatz, optionen = {}) {
  return ersatz.hole(NACHRICHTEN_PFAD, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "erfunden" }, body: NACHRICHT, ...optionen });
}

function sprich(ersatz, optionen) {
  return ersatz.hole(SPRACHAUSGABE_PFAD, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Guten Tag" }), ...optionen });
}

const aktionsPfad = (callId) => `/v2/calls/cc_callee_${callId}/actions/playback_start`;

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
  assert.equal(status.fehlerquote, 0, "ohne Einstellung zeigt /status fehlerquote 0");
  assert.equal(status.gespraechMs, STANDARD_GESPRAECH_MS, `ohne Einstellung zeigt /status gespraechMs ${STANDARD_GESPRAECH_MS}`);
  assert.deepEqual(status.unbekanntePfade, []);
  const mitDauer = await starteErsatz(t, {}, { gespraechMs: GESPRAECH_MS });
  assert.equal((await mitDauer.status()).gespraechMs, GESPRAECH_MS, `mit eingestellten ${GESPRAECH_MS} ms zeigt /status gespraechMs ${GESPRAECH_MS}`);
});

test("ERSATZ-STATUS-3: GET /status nennt den wirksamen Rueckfrage-Anteil rueckfrageAnteil in Prozent, ohne Einstellung 0, auf 10 eingestellt genau 10", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ohne = await starteErsatz(t);
  const ohneStatus = await ohne.status();
  assert.equal(ohneStatus.rueckfrageAnteil, 0, `ohne Einstellung zeigt /status rueckfrageAnteil 0, bekam ${JSON.stringify(ohneStatus)}`);
  const mit = await starteErsatz(t, {}, { rueckfrageAnteil: RUECKFRAGE_ANTEIL_PROZENT });
  const mitStatus = await mit.status();
  assert.equal(mitStatus.rueckfrageAnteil, RUECKFRAGE_ANTEIL_PROZENT, `mit eingestelltem Anteil ${RUECKFRAGE_ANTEIL_PROZENT} zeigt /status rueckfrageAnteil ${RUECKFRAGE_ANTEIL_PROZENT}, bekam ${JSON.stringify(mitStatus)}`);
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

test("ERSATZ-VERBINDUNG-1: eine ruhende Verbindung bleibt laenger offen als der laengste Test, sonst trifft die naechste Anfrage auf eine getrennte Leitung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const antwort = await ersatz.hole("/status");
  const angekuendigt = antwort.headers.get("keep-alive");
  const sekunden = Number(/timeout=(\d+)/.exec(angekuendigt)?.[1]);
  assert.ok(sekunden > LAENGSTER_TEST_S, `der Ersatz haelt ruhende Verbindungen laenger als ${LAENGSTER_TEST_S} s, kuendigt aber an: ${angekuendigt}`);
});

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

for (const [anbieter, frage] of [["das Sprachmodell", frageClaude], ["die Sprachausgabe", sprich]]) {
  test(`ERSATZ-STATUS-2: eine gehaltene Anfrage an ${anbieter} zaehlt in offeneAnfragen, nach ihrem Abbruch genau einmal nicht mehr`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const ersatz = await starteErsatz(t, {}, { wartezeiten: "echt" });
    const ruhe = (await ersatz.status()).offeneAnfragen;
    assert.ok(Number.isInteger(ruhe), `/status nennt offeneAnfragen als ganze Zahl, bekam ${ruhe}`);
    const abbruch = new AbortController();
    const gehalten = frage(ersatz, { signal: abbruch.signal }).then((antwort) => antwort.arrayBuffer()).catch(() => null);
    assert.equal(await offeneAnfragenBis(ersatz, ruhe + 1), ruhe + 1, "waehrend die Anfrage gehalten wird, zeigt /status eine offene Anfrage mehr");
    abbruch.abort();
    await gehalten;
    assert.equal(await offeneAnfragenBis(ersatz, ruhe), ruhe, "nach dem Abbruch der gehaltenen Anfrage zeigt /status wieder den Ruhewert");
    const claude = await frageClaude(ersatz);
    await claude.arrayBuffer();
    assert.equal(claude.status, HTTP_OK);
    assert.equal((await ersatz.status()).offeneAnfragen, ruhe, "eine abgebrochene und eine fertige Anfrage senken offeneAnfragen je genau einmal, nie unter den Ruhewert");
  });
}

for (const [prozent, zufall, erwartet] of [
  [50, 0.499, true],
  [50, 0.5, false],
  [0, 0, false],
  [100, 0.9999, true],
]) {
  test(`ERSATZ-FEHLERQUOTE-2: bei ${prozent} Prozent und der Zufallszahl ${zufall} trifft das Ereignis ${erwartet ? "ein" : "nicht ein"}`, () => {
    assert.equal(trifftEin(prozent, zufall), erwartet);
  });
}

test("ERSATZ-FEHLERQUOTE-2: mit Fehlerquote 0 antworten alle Aufrufe erfolgreich", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, {}, { fehlerquote: 0 });
  const { erfolg, stati } = await zaehleAntworten(() => frageClaude(ersatz));
  assert.equal(erfolg, AUFRUFE, `mit Fehlerquote 0 antworten alle ${AUFRUFE} Aufrufe erfolgreich, bekam ${JSON.stringify(stati)}`);
});

test("ERSATZ-FEHLERQUOTE-3: mit Fehlerquote 100 scheitern alle Aufrufe mit 500, /status und /ersatz/* antworten weiter 200, ein fehlender Zugang bleibt 401", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, {}, { fehlerquote: 100 });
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
