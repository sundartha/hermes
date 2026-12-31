import assert from "node:assert/strict";
import test from "node:test";

import { erzeugeEinstellungsWeg, wirksameWerte } from "../../scripts/ersatz/einstellungen.mjs";
import { fangeAntwortAuf } from "../../scripts/ersatz/hilfe.mjs";
import { erzeugeVerzoegerung } from "../../scripts/ersatz/verzoegerung.mjs";
import { starteErsatz, stelleEin, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const ECHT = Object.freeze({ wartezeiten: "echt" });
const AUS = Object.freeze({ wartezeiten: "aus" });
const AUDIO_BYTES = 200_000;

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

const zweiRunden = () => new Promise((weiter) => setImmediate(() => setImmediate(weiter)));

async function rufe(ersatz, weg, { erwartet = HTTP_OK } = {}) {
  const antwort = await ersatz.hole(weg.pfad, weg.optionen(0));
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

const naechsteWartezeitMs = (verzoegerung, { anbieter, pfad, optionen }) => verzoegerung.naechsteMs(anbieter, optionen(0).method ?? "GET", pfad);

function einstellbareVerzoegerung() {
  const werte = wirksameWerte({});
  const verzoegerung = erzeugeVerzoegerung(werte);
  const einstellungsWeg = erzeugeEinstellungsWeg(werte, { verzoegerung, gescheitertesAuflegen: { beginneVonVorn() {} }, mitschrift: { leere() {} } });
  const setze = (aenderung) => {
    const { auffang, status } = fangeAntwortAuf();
    einstellungsWeg.behandle({ roh: JSON.stringify(aenderung), antwort: auffang });
    assert.equal(status(), HTTP_OK, `${JSON.stringify(aenderung)} wird angenommen`);
  };
  return { verzoegerung, setze };
}

for (const weg of ANBIETER_WEGE) {
  test(`Wartezeiten des Ersatz-Servers: ${weg.name} (${weg.pfad}) wartet nur mit echt, nach dem Start und nach aus nicht`, () => {
    const { verzoegerung, setze } = einstellbareVerzoegerung();
    assert.equal(naechsteWartezeitMs(verzoegerung, weg), 0, "nach dem Start");
    setze(ECHT);
    const echtMs = naechsteWartezeitMs(verzoegerung, weg);
    assert.ok(echtMs > 0, `mit echt mehr als 0 ms, bekam ${echtMs}`);
    setze(AUS);
    assert.equal(naechsteWartezeitMs(verzoegerung, weg), 0, "nach dem Zurückstellen auf aus");
  });
}

test("Ersatz-Server: GET /status nennt die gesetzten Wartezeiten, nach dem Start aus, und die eigenen Wege antworten auch mit echt", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  assert.equal((await ersatz.status()).wartezeiten, "aus", "nach dem Start");
  await stelleEin(ersatz.url, ECHT);
  assert.equal((await ersatz.status()).wartezeiten, "echt", "nach dem Setzen von echt");
  for (const weg of EIGENE_WEGE) await rufe(ersatz, weg);
  await stelleEin(ersatz.url, AUS);
  assert.equal((await ersatz.status()).wartezeiten, "aus", "nach dem Zurückstellen auf aus");
});

const ALTE_NAMEN = Object.freeze(["TELNYX", "ELEVENLABS", "ANTHROPIC", "WORKOS", "STRIPE", "EXA"].map((anbieter) => `ERSATZ_WARTEZEIT_MS_${anbieter}`));

for (const wert of ["300", "abc"]) {
  test(`Ersatz-Server: stehen in der Umgebung noch alte Wartezeiten mit dem Wert ${wert}, startet er und verzögert nichts`, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatz(t, Object.fromEntries(ALTE_NAMEN.map((name) => [name, wert])));
    assert.equal((await ersatz.status()).wartezeiten, "aus");
  });
}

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

async function erwarteAbgewartet(ersatz, weg, { verzoegerung, erwartet }) {
  const mindestensMs = Math.floor(naechsteWartezeitMs(verzoegerung, weg)) - RUNDUNG_DER_ZEITGEBER_MS;
  const [abgewartet] = await ueberschrittene([mindestensMs], () => rufe(ersatz, weg, { erwartet }));
  assert.ok(abgewartet, `${weg.name} (${weg.pfad}) antwortet frühestens nach ${mindestensMs} ms, die Antwort war aber früher vollständig`);
}

test("Ersatz-Server: mit wartezeiten echt ist keine Antwort vollständig, bevor ihre Wartezeit abgelaufen ist", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t, {}, ECHT);
  const verzoegerung = erzeugeVerzoegerung(ECHT);
  for (const weg of ANBIETER_WEGE) await erwarteAbgewartet(ersatz, weg, { verzoegerung });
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
  await erwarteAbgewartet(ersatz, SPRACHMODELL, { verzoegerung: erzeugeVerzoegerung(ECHT), erwartet: HTTP_FEHLER });
});

const zieheFolge = (verzoegerung, zwischenruf = () => {}) =>
  Array.from({ length: 12 }, () => {
    zwischenruf();
    return naechsteWartezeitMs(verzoegerung, SPRACHAUSGABE);
  });

test("Wartezeiten des Ersatz-Servers: dieselben Anfragen bekommen immer dieselbe Folge verschiedener Wartezeiten, auch nach erneutem Setzen von echt und mit Anfragen an andere Anbieter dazwischen", () => {
  const erster = einstellbareVerzoegerung();
  erster.setze(ECHT);
  const erwartet = zieheFolge(erster.verzoegerung);
  assert.equal(new Set(erwartet).size, 12, `die Wartezeiten einer Folge streuen, bekam ${JSON.stringify(erwartet)}`);
  erster.setze(ECHT);
  assert.deepEqual(zieheFolge(erster.verzoegerung), erwartet, "nach erneutem Setzen von echt");
  const zweiter = einstellbareVerzoegerung();
  zweiter.setze(ECHT);
  assert.deepEqual(zieheFolge(zweiter.verzoegerung, () => naechsteWartezeitMs(zweiter.verzoegerung, TELNYX)), erwartet, "mit Telnyx-Anfragen dazwischen");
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
