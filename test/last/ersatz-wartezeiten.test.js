import assert from "node:assert/strict";
import test from "node:test";

import { erzeugeVerzoegerung } from "../../scripts/ersatz/verzoegerung.mjs";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";
const ECHT = Object.freeze({ wartezeiten: "echt" });
const AUS = Object.freeze({ wartezeiten: "aus" });
const AUDIO_BYTES = 200_000;

const SOFORT_UNTER_MS = 30;
const VERSUCHE_BIS_SOFORT = 20;
const SOFORTIGE_ANTWORTEN_GENUEGEN = 2;
const VERSUCHE_WARTEND = 5;

const sende = (koerper, kopf = {}) => ({ method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(koerper) });

const SPRACHAUSGABE = Object.freeze({
  name: "ElevenLabs Sprachausgabe",
  anbieter: "elevenlabs",
  pfad: "/v1/text-to-speech/stimme_ersatz/stream",
  optionen: () => sende({ text: "Guten Tag, hier spricht eine KI.", model_id: "eleven_flash_v2_5" }),
});
const ANRUFSTART = Object.freeze({
  name: "Telnyx Anruf starten",
  anbieter: "telnyx",
  pfad: "/v2/calls",
  optionen: (nummer) => sende({ command_id: `vorspann-wartezeit${nummer}`, from: "+4930555000321", to: "+4915112340795", webhook_url: `http://hermes.invalid/voice/vorspann?callId=wartezeit${nummer}` }, ZUGANGS_KOPF),
});
const TELNYX = Object.freeze({ name: "Telnyx", anbieter: "telnyx", pfad: "/v2/calls/cc_callee_wartezeit/actions/playback_start", optionen: () => sende({}, ZUGANGS_KOPF) });
const ELEVENLABS = Object.freeze({ name: "ElevenLabs", anbieter: "elevenlabs", pfad: "/v1/convai/conversations", optionen: () => ({}) });
const STRIPE = Object.freeze({ name: "Stripe", anbieter: "stripe", pfad: "/v1/events", optionen: () => ({ headers: ZUGANGS_KOPF }) });
const WORKOS = Object.freeze({ name: "WorkOS", anbieter: "workos", pfad: "/.well-known/openid-configuration", optionen: () => ({}) });
const SPRACHMODELL = Object.freeze({
  name: "Sprachmodell",
  anbieter: "anthropic",
  pfad: "/v1/messages",
  optionen: () => sende({ model: "claude-haiku-4-5", max_tokens: 64, messages: [{ role: "user", content: "Hallo" }] }, { "x-api-key": "erfunden" }),
});
const EXA = Object.freeze({ name: "Exa", anbieter: "exa", pfad: "/search", optionen: () => sende({ query: "Bürgeramt Mitte", numResults: 1 }) });

const ANBIETER_WEGE = Object.freeze([SPRACHAUSGABE, ANRUFSTART, TELNYX, ELEVENLABS, STRIPE, WORKOS, SPRACHMODELL, EXA]);
const EIGENE_WEGE = Object.freeze([
  { name: "Status", pfad: "/status", optionen: () => ({}) },
  { name: "Liste der Pfade", pfad: "/ersatz/pfade", optionen: () => ({}) },
  { name: "Telnyx-Schlüssel", pfad: "/ersatz/telnyx-schluessel", optionen: () => ({}) },
  { name: "Gesprächsdauer", pfad: "/ersatz/gespraechsdauer", optionen: () => sende({ nummer: "+4915112340796", dauerMs: 1000 }, ZUGANGS_KOPF) },
]);
const namen = (wege) => wege.map(({ name }) => name);

const zweiRunden = () => new Promise((weiter) => setImmediate(() => setImmediate(weiter)));

async function stelleEin(ersatz, werte) {
  const antwort = await ersatz.hole(EINSTELLUNGEN_PFAD, sende(werte, ZUGANGS_KOPF));
  assert.equal(antwort.status, HTTP_OK, `der Ersatz-Server nimmt ${JSON.stringify(werte)} an, bekam: ${await antwort.text()}`);
}

async function rufe(ersatz, weg, { nummer = 0, erwartet = HTTP_OK } = {}) {
  const antwort = await ersatz.hole(weg.pfad, weg.optionen(nummer));
  const koerper = await antwort.arrayBuffer();
  assert.equal(antwort.status, erwartet, `${weg.name} (${weg.pfad}) antwortet ${erwartet}`);
  return koerper;
}

async function ueberschrittene(fristenMs, arbeit) {
  const fristen = fristenMs.map((ms) => AbortSignal.timeout(ms));
  await arbeit();
  await zweiRunden();
  return fristen.map((frist) => frist.aborted);
}

async function sofortigeAntworten(ersatz, weg, { versuche, genuegen = versuche, erwartet }) {
  let sofort = 0;
  for (let nummer = 0; nummer < versuche && sofort < genuegen; nummer += 1) {
    const [zuSpaet] = await ueberschrittene([SOFORT_UNTER_MS], () => rufe(ersatz, weg, { nummer, erwartet }));
    if (!zuSpaet) sofort += 1;
  }
  return sofort;
}

async function erwarteSofort(ersatz, wege, fall) {
  for (const weg of wege) {
    const sofort = await sofortigeAntworten(ersatz, weg, { versuche: VERSUCHE_BIS_SOFORT, genuegen: SOFORTIGE_ANTWORTEN_GENUEGEN });
    assert.equal(sofort, SOFORTIGE_ANTWORTEN_GENUEGEN, `${fall} antwortet ${weg.name} (${weg.pfad}) ohne Wartezeit, von ${VERSUCHE_BIS_SOFORT} Antworten kamen aber nur ${sofort} in unter ${SOFORT_UNTER_MS} ms`);
  }
}

async function erwarteWartend(ersatz, wege, { fall, erwartet }) {
  const sofort = await Promise.all(wege.map((weg) => sofortigeAntworten(ersatz, weg, { versuche: VERSUCHE_WARTEND, erwartet })));
  const unverzoegert = wege.filter((leer, stelle) => sofort[stelle] > VERSUCHE_WARTEND / 2);
  assert.deepEqual(namen(unverzoegert), [], `${fall}: diese Wege antworten ohne Wartezeit`);
}

test("Ersatz-Server: nur mit wartezeiten echt warten die Wege der Anbieter, nach dem Start und nach aus antwortet alles sofort, die eigenen Wege des Ersatz-Servers immer", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  const alle = [...ANBIETER_WEGE, ...EIGENE_WEGE];
  await erwarteSofort(ersatz, alle, "nach dem Start");
  await stelleEin(ersatz, ECHT);
  await erwarteWartend(ersatz, ANBIETER_WEGE, { fall: "mit echt" });
  await erwarteSofort(ersatz, EIGENE_WEGE, "mit echt");
  await stelleEin(ersatz, AUS);
  await erwarteSofort(ersatz, alle, "nach dem Zurückstellen auf aus");
});

const ALTE_NAMEN = Object.freeze(["TELNYX", "ELEVENLABS", "ANTHROPIC", "WORKOS", "STRIPE", "EXA"].map((anbieter) => `ERSATZ_WARTEZEIT_MS_${anbieter}`));

for (const wert of ["300", "abc"]) {
  test(`Ersatz-Server: stehen in der Umgebung noch alte Wartezeiten mit dem Wert ${wert}, startet er und verzögert nichts`, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatz(t, Object.fromEntries(ALTE_NAMEN.map((name) => [name, wert])));
    await erwarteSofort(ersatz, ANBIETER_WEGE, "mit den alten Umgebungsvariablen");
  });
}

const naechsteWartezeitMs = (verzoegerung, { anbieter, pfad, optionen }) => verzoegerung.naechsteMs(anbieter, optionen(0).method ?? "GET", pfad);

const ZIEHUNGEN = 1000;
const STELLE_MEDIAN = 499;
const STELLE_P95 = 949;
const ABWEICHUNG_HOECHSTENS = 0.08;

function erwarteNahe(bekommenMs, erwartetMs, was) {
  const abweichung = Math.abs(bekommenMs / erwartetMs - 1);
  assert.ok(abweichung <= ABWEICHUNG_HOECHSTENS, `${was} liegt höchstens 8 % neben ${erwartetMs} ms, bekam ${Math.round(bekommenMs)} ms`);
}

for (const [weg, medianMs, p95Ms] of [
  [SPRACHAUSGABE, 1370, 2650],
  [ANRUFSTART, 535, 1030],
  [TELNYX, 150, 400],
  [ELEVENLABS, 200, 500],
  [STRIPE, 300, 800],
  [WORKOS, 200, 500],
  [SPRACHMODELL, 1500, 4000],
  [EXA, 1000, 2500],
]) {
  test(`Wartezeiten des Ersatz-Servers: ${weg.name} braucht mit echt im Median rund ${medianMs} ms, und 95 % der Antworten brauchen höchstens rund ${p95Ms} ms`, () => {
    const verzoegerung = erzeugeVerzoegerung(ECHT);
    const sortiert = Array.from({ length: ZIEHUNGEN }, () => naechsteWartezeitMs(verzoegerung, weg)).sort((a, b) => a - b);
    erwarteNahe(sortiert[STELLE_MEDIAN], medianMs, `der Median von ${weg.name}`);
    erwarteNahe(sortiert[STELLE_P95], p95Ms, `das p95 von ${weg.name}`);
  });
}

const RUNDUNG_DER_ZEITGEBER_MS = 5;

test("Ersatz-Server: mit wartezeiten echt ist keine Antwort vollständig, bevor ihre Wartezeit abgelaufen ist", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t, {}, ECHT);
  const verzoegerung = erzeugeVerzoegerung(ECHT);
  for (const weg of ANBIETER_WEGE) {
    const mindestensMs = Math.floor(naechsteWartezeitMs(verzoegerung, weg)) - RUNDUNG_DER_ZEITGEBER_MS;
    const [abgewartet] = await ueberschrittene([mindestensMs], () => rufe(ersatz, weg));
    assert.ok(abgewartet, `${weg.name} (${weg.pfad}) antwortet frühestens nach ${mindestensMs} ms, die Antwort war aber früher vollständig`);
  }
});

async function beginneSprachausgabe(ersatz) {
  const antwort = await ersatz.hole(SPRACHAUSGABE.pfad, SPRACHAUSGABE.optionen());
  const leser = antwort.body.getReader();
  const erstes = await leser.read();
  return { status: antwort.status, leser, erstesStueckBytes: erstes.value?.length ?? 0 };
}

async function liesRest(leser, bisher) {
  const { done, value } = await leser.read();
  return done ? bisher : liesRest(leser, bisher + value.length);
}

const GLEICHZEITIGE_SPRACHAUSGABEN = 20;

test("Ersatz-Server: mit wartezeiten echt beginnt die Sprachausgabe sofort mit Ton, nur das Ende lässt auf sich warten, sonst bricht Hermes den Anrufstart ab", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t, {}, ECHT);
  let vollstaendig = 0;
  const begonnen = await Promise.all(
    Array.from({ length: GLEICHZEITIGE_SPRACHAUSGABEN }, async () => {
      const { status, leser, erstesStueckBytes } = await beginneSprachausgabe(ersatz);
      const bytes = liesRest(leser, erstesStueckBytes).then((summe) => {
        vollstaendig += 1;
        return summe;
      });
      return { status, erstesStueckBytes, bytes };
    }),
  );
  assert.equal(vollstaendig, 0, "alle Sprachausgaben haben begonnen, bevor die erste vollständig ist");
  for (const { status, erstesStueckBytes, bytes } of begonnen) {
    assert.equal(status, HTTP_OK, "die Sprachausgabe antwortet 200");
    assert.ok(erstesStueckBytes > 0, "das erste Tonstück ist nicht leer");
    assert.equal(await bytes, AUDIO_BYTES, `der ganze Ton hat ${AUDIO_BYTES} Byte`);
  }
});

test("Ersatz-Server: mit wartezeiten echt kommt ein erfundener Fehler als 500 nach der Wartezeit, auch die Sprachausgabe meldet dann 500 statt eines abgebrochenen Tons", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t, {}, { ...ECHT, fehlerquote: 100 });
  await rufe(ersatz, SPRACHAUSGABE, { erwartet: HTTP_FEHLER });
  await erwarteWartend(ersatz, [SPRACHMODELL], { fall: "mit echt und erfundenen Fehlern", erwartet: HTTP_FEHLER });
});

const FOLGE_LAENGE = 12;
const MESS_STUFE_MS = 25;
const MESS_STUFEN = 400;
const MESS_TOLERANZ_MS = 250;
const ohneZwischenruf = async () => {};

async function messeFolge(ersatz, zwischenruf = ohneZwischenruf) {
  const laufend = [];
  for (let nummer = 0; nummer < FOLGE_LAENGE; nummer += 1) {
    const fristen = Array.from({ length: MESS_STUFEN }, (leer, stufe) => AbortSignal.timeout((stufe + 1) * MESS_STUFE_MS));
    const { leser, erstesStueckBytes } = await beginneSprachausgabe(ersatz);
    laufend.push(liesRest(leser, erstesStueckBytes).then(() => fristen.filter((frist) => frist.aborted).length * MESS_STUFE_MS));
    await zwischenruf();
  }
  return Promise.all(laufend);
}

function erwarteGleicheFolge(folge, erwartet, fall) {
  const gleich = folge.every((ms, stelle) => Math.abs(ms - erwartet[stelle]) <= MESS_TOLERANZ_MS);
  assert.ok(gleich, `${fall}: die Wartezeiten stimmen Anfrage für Anfrage überein (Messtoleranz ${MESS_TOLERANZ_MS} ms), bekam ${JSON.stringify(folge)} statt ${JSON.stringify(erwartet)}`);
}

test("Ersatz-Server: dieselben Anfragen bekommen in jedem Lauf dieselben Wartezeiten, nach einem Neustart, nach erneutem Setzen von echt und mit Anfragen an andere Anbieter dazwischen", ZEITGRENZE, async (t) => {
  const erster = await starteErsatz(t, {}, ECHT);
  const erwartet = await messeFolge(erster);
  assert.ok(Math.max(...erwartet) - Math.min(...erwartet) > 2 * MESS_TOLERANZ_MS, `die Wartezeiten einer Folge streuen, bekam ${JSON.stringify(erwartet)}`);
  await stelleEin(erster, ECHT);
  erwarteGleicheFolge(await messeFolge(erster), erwartet, "nach erneutem Setzen von echt am laufenden Server");
  const zweiter = await starteErsatz(t, {}, ECHT);
  erwarteGleicheFolge(await messeFolge(zweiter, () => rufe(zweiter, TELNYX)), erwartet, "an einem neu gestarteten Server mit Telnyx-Anfragen dazwischen");
});

const QUELLE_ANNAHME = /^Annahme/;
const QUELLE_PRODUKTION = /Produktion.*\d{1,2}\.\d{1,2}\.\d{4}/;

function pruefeZeile(zeile, wo) {
  const { medianMs, p95Ms, quelle } = zeile ?? {};
  assert.ok(Number.isFinite(medianMs) && medianMs > 0, `${wo} nennt einen Median, bekam ${JSON.stringify(zeile)}`);
  assert.ok(Number.isFinite(p95Ms) && p95Ms > medianMs, `${wo} nennt ein p95 über dem Median, bekam ${JSON.stringify(zeile)}`);
  assert.ok(QUELLE_ANNAHME.test(quelle) || QUELLE_PRODUKTION.test(quelle), `${wo} ist als „Annahme“ gekennzeichnet oder nennt die Produktion mit Zeitraum, bekam ${JSON.stringify(zeile)}`);
}

test("Wartezeiten des Ersatz-Servers: jeder Anbieter hat einen Standard, jede Zeile nennt Median, p95 und Quelle, jede Ausnahme gehört zu einem Weg, den es gibt", ZEITGRENZE, async (t) => {
  const { WARTEZEITEN } = await import("../../scripts/ersatz/wartezeiten.mjs");
  const ersatz = await starteErsatz(t);
  const pfade = await (await ersatz.hole("/ersatz/pfade")).json();
  const anbieter = [...new Set(pfade.map(({ dienst }) => dienst))].filter((dienst) => dienst !== "ersatz");
  assert.deepEqual(Object.keys(WARTEZEITEN).sort(), anbieter.sort(), "die Tabelle nennt genau die Anbieter, die der Ersatz-Server nachspielt");
  for (const [dienst, { standard, wege }] of Object.entries(WARTEZEITEN)) {
    pruefeZeile(standard, `der Standard von ${dienst}`);
    for (const { methode, vorlage, ...zeile } of wege) {
      pruefeZeile(zeile, `${methode} ${vorlage}`);
      assert.ok(pfade.some((pfad) => pfad.dienst === dienst && pfad.methode === methode && pfad.vorlage === vorlage), `${methode} ${vorlage} ist ein Weg von ${dienst}`);
    }
  }
});
