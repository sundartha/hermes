import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ERSATZ_ZUGANG_FALSCH, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteEmpfaenger, starteErsatz, waehleAngerufenen, waehleElBein, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_VERBOTEN = 403;
const HTTP_ZU_VIELE = 429;
const DAUER_PFAD = "/ersatz/gespraechsdauer";
const EINGEHEND_PFAD = "/ersatz/eingehend";
const EINGANG_PFAD = "/voice/incoming";
const STATUS_PFAD = "/voice/status";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const AGENT_ID = "agent_ersatz_dauer";
const MANDANTEN_NUMMER = "+4930555000309";
const BINDUNGS_TOKEN = "bindung-dauer";

const STANDARD_MS = 400;
const LANGER_STANDARD_MS = 3000;
const LANGER_STANDARD_MINDESTENS_S = 2;
const GEMELDET_MS = 2100;
const GEMELDET_S = Object.freeze({ mindestens: 3, hoechstens: 4 });
const LANG_GEMELDET_MS = 3000;
const LANG_GEMELDET_S = 3;
const ERSETZT_MS = 10_000;
const ANRUFE_GEGEN_ZUFALL = 20;
const HOECHSTE_DAUER_MS = 7_200_000;
const HOECHSTENS_GEMERKT = 1000;
const KURZ_VOR_ABLAUF_MS = 580_000;
const UEBER_DEN_ABLAUF_MS = 21_000;
const UHR_GESTELLT = "Testuhr vorgestellt";

const nummer = (stelle) => `+4915112${String(stelle).padStart(6, "0")}`;

const texml =
  `<Response><Dial><Sip statusCallback="https://hermes.example/voice/el-bein">` +
  `sip:${MANDANTEN_NUMMER}@sip.rtc.elevenlabs.io?X-Hermes-Call-Binding=${BINDUNGS_TOKEN}</Sip></Dial></Response>`;

async function starteWelt(t, { umgebung = {}, gespraechMs = STANDARD_MS } = {}) {
  const hermes = { lehntBindungAb: false };
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === EINGANG_PFAD) {
      antwort.writeHead(HTTP_OK, { "content-type": "text/xml" });
      return antwort.end(texml);
    }
    if (meldung.pfad === INIT_PFAD && hermes.lehntBindungAb) return antworteMit(antwort, HTTP_VERBOTEN);
    return antworteMit(antwort, HTTP_OK, meldung.pfad === INIT_PFAD ? { type: "conversation_initiation_client_data", dynamic_variables: {} } : {});
  });
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url, ELEVENLABS_AGENT_ID: AGENT_ID, ...umgebung }, { gespraechMs });
  return { t, hermes, empfaenger, ersatz };
}

async function melde({ ersatz }, koerper, kopf = ZUGANGS_KOPF) {
  const body = typeof koerper === "string" ? koerper : JSON.stringify(koerper);
  const antwort = await ersatz.hole(DAUER_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body });
  await antwort.arrayBuffer();
  return antwort.status;
}

async function meldeGueltig(welt, rufnummer, dauerMs) {
  assert.equal(await melde(welt, { nummer: rufnummer, dauerMs }), HTTP_OK, `POST ${DAUER_PFAD} nimmt ${dauerMs} ms fuer eine Rufnummer an`);
}

const warteAufMeldung = ({ t, empfaenger }, passt) => warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().find(passt));

async function beginneAusgehend(welt, rufnummer) {
  const callId = randomUUID();
  const bein = `cc_callee_${callId}`;
  await waehleAngerufenen(welt.ersatz, { callId, von: MANDANTEN_NUMMER, ziel: rufnummer });
  await warteAufMeldung(welt, (meldung) => meldung.ereignis === "call.answered" && meldung.bein === bein);
  await waehleElBein(welt.ersatz, { callId, von: MANDANTEN_NUMMER, agentId: AGENT_ID, token: BINDUNGS_TOKEN });
  return { konversation: `conv_${callId}`, istEnde: (meldung) => meldung.ereignis === "call.hangup" && meldung.bein === bein };
}

async function beginneEingehend({ ersatz }, rufnummer) {
  const antwort = await ersatz.hole(EINGEHEND_PFAD, { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: JSON.stringify({ from: rufnummer, to: MANDANTEN_NUMMER }) });
  assert.equal(antwort.status, HTTP_OK, `POST ${EINGEHEND_PFAD} startet den eingehenden Anruf`);
  const { data } = await antwort.json();
  return { konversation: `conv_in_${data.call_sid}`, istEnde: (meldung) => meldung.pfad === STATUS_PFAD && meldung.formular?.CallSid === data.call_sid };
}

async function dauerInSekunden(welt, anruf) {
  await warteAufMeldung(welt, anruf.istEnde);
  const antwort = await welt.ersatz.hole(`/v1/convai/conversations/${anruf.konversation}`, { headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
  const gespraech = await antwort.json();
  assert.equal(gespraech.status, "done", `nach dem Auflegen ist das Gespraech beendet, bekam ${JSON.stringify(gespraech)}`);
  return gespraech.metadata.call_duration_secs;
}

const RICHTUNGEN = Object.freeze([
  ["ausgehend", beginneAusgehend],
  ["eingehend", beginneEingehend],
]);

const telefoniere = async (welt, beginne, rufnummer) => dauerInSekunden(welt, await beginne(welt, rufnummer));

function erwarteGemeldeteDauer(sekunden, fall) {
  assert.ok(sekunden >= GEMELDET_S.mindestens && sekunden <= GEMELDET_S.hoechstens, `${fall}: gemeldet waren ${GEMELDET_MS} ms, das Gespraech dauerte (aufgerundet) ${sekunden} s`);
}

function erwarteUebliche(sekunden, fall) {
  assert.ok(sekunden < LANG_GEMELDET_S, `${fall}: das Gespraech dauert wie ueblich um ${STANDARD_MS} ms und nicht die gemeldeten ${LANG_GEMELDET_MS} ms, gemessen ${sekunden} s`);
}

for (const [richtung, beginne] of RICHTUNGEN) {
  test(`Ersatz-Server, Anruf ${richtung}: jedes Gespraech dauert genau so lange, wie fuer die Rufnummer gemeldet, ohne Streuung`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);
    const nummern = Array.from({ length: ANRUFE_GEGEN_ZUFALL }, (leer, stelle) => nummer(stelle));
    for (const rufnummer of nummern) await meldeGueltig(welt, rufnummer, GEMELDET_MS);
    const dauern = await Promise.all(nummern.map((rufnummer) => telefoniere(welt, beginne, rufnummer)));
    for (const sekunden of dauern) erwarteGemeldeteDauer(sekunden, `alle Dauern ${JSON.stringify(dauern)}`);
  });

  test(`Ersatz-Server, Anruf ${richtung}: die gemeldete Dauer gilt nur fuer diese Rufnummer und nur fuer einen Anruf`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);
    await meldeGueltig(welt, nummer(1), LANG_GEMELDET_MS);
    erwarteUebliche(await telefoniere(welt, beginne, nummer(2)), "Anruf einer anderen Rufnummer");
    const erster = await beginne(welt, nummer(1));
    erwarteUebliche(await telefoniere(welt, beginne, nummer(1)), "zweiter Anruf derselben Rufnummer, waehrend der erste laeuft");
    const sekunden = await dauerInSekunden(welt, erster);
    assert.ok(sekunden >= LANG_GEMELDET_S, `der erste Anruf dauert die gemeldeten ${LANG_GEMELDET_MS} ms, gemessen ${sekunden} s`);
  });

  test(`Ersatz-Server, Anruf ${richtung}: scheitert der Anruf an der abgelehnten Bindung, ist die gemeldete Dauer verbraucht`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);
    await meldeGueltig(welt, nummer(1), LANG_GEMELDET_MS);
    welt.hermes.lehntBindungAb = true;
    const gescheitert = await beginne(welt, nummer(1));
    await warteAufMeldung(welt, gescheitert.istEnde);
    welt.hermes.lehntBindungAb = false;
    erwarteUebliche(await telefoniere(welt, beginne, nummer(1)), "naechster Anruf nach dem gescheiterten");
  });
}

test("Ersatz-Server: eine neue Meldung fuer dieselbe Rufnummer ersetzt die alte", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t);
  await meldeGueltig(welt, nummer(1), ERSETZT_MS);
  await meldeGueltig(welt, nummer(1), GEMELDET_MS);
  erwarteGemeldeteDauer(await telefoniere(welt, beginneAusgehend, nummer(1)), "Anruf nach der zweiten Meldung");
  erwarteUebliche(await telefoniere(welt, beginneAusgehend, nummer(1)), "die ersetzte Meldung gilt auch fuer den naechsten Anruf nicht");
});

function verstellbareUhr(schritte) {
  const vorspann = [
    "const echt = Date.now;",
    `const schritte = ${JSON.stringify(schritte)};`,
    "let vor = 0;",
    "Date.now = () => echt() + vor;",
    `process.on("SIGUSR2", () => { vor += schritte.shift(); console.log("${UHR_GESTELLT}, noch " + schritte.length); });`,
  ].join("\n");
  return { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(vorspann)}` };
}

async function stelleUhrVor({ t, ersatz }, nochOffen) {
  ersatz.kind.kill("SIGUSR2");
  await warteBis(t, { quellen: [ersatz.ereignisse], kind: ersatz.kind, ausgabe: ersatz.ausgabe }, () => ersatz.ausgabe().includes(`${UHR_GESTELLT}, noch ${nochOffen}`));
}

test("Ersatz-Server: ohne Anruf verfaellt die gemeldete Dauer nach 10 Minuten, kurz davor gilt sie noch", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { umgebung: verstellbareUhr([KURZ_VOR_ABLAUF_MS, UEBER_DEN_ABLAUF_MS]) });
  await meldeGueltig(welt, nummer(1), GEMELDET_MS);
  await meldeGueltig(welt, nummer(2), LANG_GEMELDET_MS);
  await stelleUhrVor(welt, 1);
  erwarteGemeldeteDauer(await telefoniere(welt, beginneAusgehend, nummer(1)), "Anruf kurz vor Ablauf der 10 Minuten");
  await stelleUhrVor(welt, 0);
  erwarteUebliche(await telefoniere(welt, beginneAusgehend, nummer(2)), "Anruf nach Ablauf der 10 Minuten");
});

test("Ersatz-Server: sind 1000 Dauern gemerkt, wird eine weitere Rufnummer mit 429 abgelehnt, bis die alten nach 10 Minuten verfallen sind", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { umgebung: verstellbareUhr([KURZ_VOR_ABLAUF_MS + UEBER_DEN_ABLAUF_MS]) });
  for (let stelle = 0; stelle < HOECHSTENS_GEMERKT; stelle += 1) await meldeGueltig(welt, nummer(stelle), GEMELDET_MS);
  const weitere = { nummer: nummer(HOECHSTENS_GEMERKT), dauerMs: GEMELDET_MS };
  assert.equal(await melde(welt, weitere), HTTP_ZU_VIELE, `die Meldung fuer Rufnummer ${HOECHSTENS_GEMERKT + 1} wird abgelehnt`);
  await meldeGueltig(welt, nummer(0), GEMELDET_MS);
  await stelleUhrVor(welt, 0);
  assert.equal(await melde(welt, weitere), HTTP_OK, "verfallene Dauern zaehlen nicht mehr mit");
});

test("Ersatz-Server: ohne gueltigen Zugang wird keine Gespraechsdauer angenommen oder gemerkt", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { gespraechMs: LANGER_STANDARD_MS });
  const faelle = [["ohne Bearer", {}], ["mit falschem Bearer", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]];
  for (const [stelle, [fall, kopf]] of faelle.entries())
    assert.equal(await melde(welt, { nummer: nummer(stelle), dauerMs: 1 }, kopf), HTTP_NICHT_BERECHTIGT, `POST ${DAUER_PFAD} ${fall} antwortet 401`);
  const dauern = await Promise.all(faelle.map((fall, stelle) => telefoniere(welt, beginneAusgehend, nummer(stelle))));
  for (const [stelle, [fall]] of faelle.entries())
    assert.ok(dauern[stelle] >= LANGER_STANDARD_MINDESTENS_S, `die Meldung ${fall} (1 ms) gilt nicht, das Gespraech dauerte ${dauern[stelle]} s`);
});

const UNGUELTIGE_DAUERN = Object.freeze(["0", "-1", "1.5", '"150"', String(HOECHSTE_DAUER_MS + 1), "1e999", "null", "true", "[150]"]);
const UNGUELTIGE_NUMMERN = Object.freeze([
  ["nummer fehlt", '{"dauerMs":150}'],
  ["nummer ist leer", '{"nummer":"","dauerMs":150}'],
  ["nummer ist eine Zahl", '{"nummer":4915112000001,"dauerMs":150}'],
  ["nummer ist null", '{"nummer":null,"dauerMs":150}'],
  ["der Koerper ist kein JSON", "keine Angabe"],
]);

test("Ersatz-Server: eine unbrauchbare Rufnummer oder Gespraechsdauer wird mit 400 abgelehnt und nicht gemerkt, 1 ms und 2 Stunden sind erlaubt", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { gespraechMs: LANGER_STANDARD_MS });
  for (const [fall, koerper] of UNGUELTIGE_NUMMERN) assert.equal(await melde(welt, koerper), HTTP_UNGUELTIG, `${fall}: POST ${DAUER_PFAD} antwortet 400`);
  const koerper = [...UNGUELTIGE_DAUERN.map((dauer, stelle) => `{"nummer":"${nummer(stelle)}","dauerMs":${dauer}}`), `{"nummer":"${nummer(UNGUELTIGE_DAUERN.length)}"}`];
  for (const roh of koerper) assert.equal(await melde(welt, roh), HTTP_UNGUELTIG, `POST ${DAUER_PFAD} mit ${roh} antwortet 400`);
  const dauern = await Promise.all(koerper.map((roh, stelle) => telefoniere(welt, beginneAusgehend, nummer(stelle))));
  for (const [stelle, roh] of koerper.entries())
    assert.ok(dauern[stelle] >= LANGER_STANDARD_MINDESTENS_S, `die abgelehnte Meldung ${roh} gilt nicht, das Gespraech dauerte ${dauern[stelle]} s`);
  for (const dauerMs of [1, HOECHSTE_DAUER_MS]) await meldeGueltig(welt, nummer(koerper.length), dauerMs);
});

test("Ersatz-Server: GET /ersatz/pfade nennt den Weg, ueber den der Lastlauf die Gespraechsdauer meldet", ZEITGRENZE, async (t) => {
  const { ersatz } = await starteWelt(t);
  const wege = await (await ersatz.hole("/ersatz/pfade")).json();
  assert.ok(wege.some(({ methode, vorlage }) => methode === "POST" && vorlage === DAUER_PFAD), `POST ${DAUER_PFAD} steht in der Liste ${JSON.stringify(wege.map(({ methode, vorlage }) => `${methode} ${vorlage}`))}`);
});
