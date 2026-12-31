import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import test from "node:test";

import { wirksameWerte } from "../../scripts/ersatz/einstellungen.mjs";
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
  test(`ERSATZ-CPU-3: wenn RENDER_CPU_COUNT ${fall}, rechnet der Ersatz mit den Kernen des Rechners`, () => {
    assert.equal(wirksameWerte({ RENDER_CPU_COUNT: wert }).cpuAnzahl, availableParallelism());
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

test("ERSATZ-FEHLERQUOTE-3: mit Fehlerquote 100", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, {}, { fehlerquote: 100 });
  await t.test("scheitern alle Aufrufe mit 500", async () => {
    const { fehler, stati } = await zaehleAntworten(() => frageClaude(ersatz));
    assert.equal(fehler, AUFRUFE, `mit Fehlerquote 100 scheitern alle ${AUFRUFE} Aufrufe mit 500, bekam ${JSON.stringify(stati)}`);
  });
  await t.test("kommt der Fehler als lesbares JSON", async () => {
    const gescheitert = await frageClaude(ersatz);
    assert.match(gescheitert.headers.get("content-type") ?? "", /application\/json/);
    assert.notEqual(await gescheitert.json().catch(() => null), null);
  });
  for (const pfad of [STATUS_PFAD, SCHLUESSEL_PFAD]) {
    await t.test(`antwortet ${pfad} weiter mit 200`, async () => {
      const antwort = await ersatz.hole(pfad);
      await antwort.arrayBuffer();
      assert.equal(antwort.status, HTTP_OK);
    });
  }
  for (const [fall, kopf] of [["ohne Bearer", {}], ["mit falschem Bearer", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
    await t.test(`bleibt ein Telnyx-Aufruf ${fall} bei 401`, async () => {
      const antwort = await ersatz.hole(aktionsPfad("fehlerquote"), { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: "{}" });
      await antwort.arrayBuffer();
      assert.equal(antwort.status, HTTP_NICHT_BERECHTIGT);
    });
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
