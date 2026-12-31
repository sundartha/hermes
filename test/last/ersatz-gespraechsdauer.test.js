import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { erzeugeDauern } from "../../scripts/ersatz/elevenlabs.mjs";
import { ERSATZ_ZUGANG_FALSCH, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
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

const KURZ_MS = 1;
const LANGER_STANDARD_MS = 3000;
const LANGER_STANDARD_MINDESTENS_S = 2;
const GEMELDET_MS = 2100;
const HOECHSTE_DAUER_MS = 7_200_000;
const HOECHSTENS_GEMERKT = 1000;
const UEBER_DEN_ABLAUF_MS = 601_000;
const UHR_GESTELLT = "Testuhr vorgestellt";

const nummer = (stelle) => `+4915112${String(stelle).padStart(6, "0")}`;

const texml =
  `<Response><Dial><Sip statusCallback="https://hermes.example/voice/el-bein">` +
  `sip:${MANDANTEN_NUMMER}@sip.rtc.elevenlabs.io?X-Hermes-Call-Binding=${BINDUNGS_TOKEN}</Sip></Dial></Response>`;

async function starteWelt(t, { umgebung = {}, gespraechMs = KURZ_MS } = {}) {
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

async function gespraechVon({ ersatz }, { konversation }) {
  const antwort = await ersatz.hole(`/v1/convai/conversations/${konversation}`, { headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
  return antwort.json();
}

const warteAufEnde = ({ t, empfaenger }, { konversation, istEnde }) => warteAufMeldungen(t, empfaenger, { worauf: `das Ende des Gespraechs ${konversation}`, bedingung: (meldungen) => meldungen.some(istEnde) });

async function dauerInSekunden(welt, anruf) {
  await warteAufEnde(welt, anruf);
  const gespraech = await gespraechVon(welt, anruf);
  assert.equal(gespraech.status, "done", `nach dem Auflegen ist das Gespraech beendet, bekam ${JSON.stringify(gespraech)}`);
  return gespraech.metadata.call_duration_secs;
}

const RICHTUNGEN = Object.freeze([
  ["ausgehend", beginneAusgehend],
  ["eingehend", beginneEingehend],
]);

const telefoniere = async (welt, beginne, rufnummer) => dauerInSekunden(welt, await beginne(welt, rufnummer));

for (const [richtung, beginne] of RICHTUNGEN) {
  test(`Ersatz-Server, Anruf ${richtung}: ist fuer die Rufnummer 1 ms gemeldet, endet das Gespraech, obwohl es sonst 2 Stunden dauert`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t, { gespraechMs: HOECHSTE_DAUER_MS });
    await meldeGueltig(welt, nummer(1), KURZ_MS);
    const anruf = await beginne(welt, nummer(1));
    await warteAufEnde(welt, anruf);
    assert.equal((await gespraechVon(welt, anruf)).status, "done");
  });

  test(`Ersatz-Server, Anruf ${richtung}: die gemeldete Dauer gilt nur fuer den ersten Anruf der Rufnummer, der zweite endet waehrenddessen nach der ueblichen Dauer`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);
    await meldeGueltig(welt, nummer(1), HOECHSTE_DAUER_MS);
    const erster = await beginne(welt, nummer(1));
    await warteAufMeldung(welt, (meldung) => meldung.pfad === INIT_PFAD && meldung.daten.conversation_id === erster.konversation);
    await warteAufEnde(welt, await beginne(welt, nummer(1)));
    assert.equal((await gespraechVon(welt, erster)).status, "in-progress", "der erste Anruf laeuft die gemeldeten 2 Stunden");
  });

  test(`Ersatz-Server, Anruf ${richtung}: scheitert der Anruf an der abgelehnten Bindung, ist die gemeldete Dauer verbraucht, und der naechste endet nach der ueblichen`, ZEITGRENZE, async (t) => {
    const welt = await starteWelt(t);
    await meldeGueltig(welt, nummer(1), HOECHSTE_DAUER_MS);
    welt.hermes.lehntBindungAb = true;
    await warteAufEnde(welt, await beginne(welt, nummer(1)));
    welt.hermes.lehntBindungAb = false;
    const naechster = await beginne(welt, nummer(1));
    await warteAufEnde(welt, naechster);
    assert.equal((await gespraechVon(welt, naechster)).status, "done");
  });
}

const UEBLICH_400 = Object.freeze({ gespraechMs: 400 });

for (const [gespraechMs, zufall, erwartetMs] of [
  [2000, 0, 1000],
  [2000, 0.5, 2000],
  [2000, 0.99, 2980],
  [400, 0, 200],
  [400, 0.5, 400],
  [400, 0.99, 596],
]) {
  test(`Gespraechsdauer im Ersatz-Server: ohne Meldung streut sie um die eingestellten ${gespraechMs} ms, bei der Zufallszahl ${zufall} sind es ${erwartetMs} ms`, () => {
    const dauern = erzeugeDauern({ gespraechMs }, () => zufall);
    assert.equal(dauern.verbrauche(nummer(1)), erwartetMs);
  });
}

for (const zufall of [0, 0.5, 0.99]) {
  test(`Gespraechsdauer im Ersatz-Server: die gemeldeten 2100 ms gelten genau, auch bei der Zufallszahl ${zufall}`, () => {
    const dauern = erzeugeDauern(UEBLICH_400, () => zufall);
    dauern.merke(nummer(1), 2100);
    assert.equal(dauern.verbrauche(nummer(1)), 2100);
  });
}

test("Gespraechsdauer im Ersatz-Server: die Meldung gilt nicht fuer eine andere Rufnummer", () => {
  const dauern = erzeugeDauern(UEBLICH_400, () => 0.5);
  dauern.merke(nummer(1), 2100);
  assert.equal(dauern.verbrauche(nummer(2)), 400);
});

test("Gespraechsdauer im Ersatz-Server: die Meldung gilt nur fuer einen Anruf, der zweite dauert wie ueblich", () => {
  const dauern = erzeugeDauern(UEBLICH_400, () => 0.5);
  dauern.merke(nummer(1), 2100);
  assert.deepEqual([dauern.verbrauche(nummer(1)), dauern.verbrauche(nummer(1))], [2100, 400]);
});

test("Gespraechsdauer im Ersatz-Server: eine neue Meldung fuer dieselbe Rufnummer ersetzt die alte, auch fuer den naechsten Anruf", () => {
  const dauern = erzeugeDauern(UEBLICH_400, () => 0.5);
  dauern.merke(nummer(1), 10_000);
  dauern.merke(nummer(1), 2100);
  assert.deepEqual([dauern.verbrauche(nummer(1)), dauern.verbrauche(nummer(1))], [2100, 400]);
});

for (const [alterS, erwartetMs, folge] of [
  [580, 2100, "gilt sie noch"],
  [601, 400, "ist sie verfallen"],
]) {
  test(`Gespraechsdauer im Ersatz-Server: ${alterS} Sekunden nach der Meldung ${folge}`, (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    const dauern = erzeugeDauern(UEBLICH_400, () => 0.5);
    dauern.merke(nummer(1), 2100);
    t.mock.timers.tick(alterS * 1000);
    assert.equal(dauern.verbrauche(nummer(1)), erwartetMs);
  });
}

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

test("Ersatz-Server: sind 1000 Dauern gemerkt, wird eine weitere Rufnummer mit 429 abgelehnt, bis die alten nach 10 Minuten verfallen sind", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t, { umgebung: verstellbareUhr([UEBER_DEN_ABLAUF_MS]) });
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
