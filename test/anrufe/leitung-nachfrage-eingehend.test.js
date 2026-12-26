import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { CONVERSATION_DONE_WITH_ANALYSIS, CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import {
  EINGEHEND_SQL, ENDE_SQL, KEINE_ANTWORT, KEIN_JSON, TEXML_OHNE_STATUS, TEXML_UNBEKANNT,
  fehler, gespraechVon, nachfrageUmgebung, sidVon, starteTelnyxUndElevenLabs, texmlBeendet, texmlMitEndezeitText, texmlStatus,
} from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const SPAETESTENS_MS = 10_000;
const TAKT_MS = 50;
const ERNEUT_MS = 300;
const DREI_WIEDERHOLUNGEN_MS = 7 * ERNEUT_MS + 1_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const NACHFRAGE_ABSTAND_S = 61;
const ERGEBNIS_ABSTAND_S = 2;
const ABRUFE_BIS_ZUM_ERGEBNIS = 5;
const TELNYX_FRIST_UEBERSCHRITTEN_S = 10;
const ZWEI_STUNDEN_FUENF_MINUTEN_S = 7_500;
const LANGE_HOECHSTDAUER_S = 36_000;
const ZUSAMMENFASSUNG = "Rueckruf am Donnerstag gewuenscht.";

const wunschIn = (kennung) => `Bitte rufen Sie wegen ${kennung} zurueck.`;
const fertigesGespraech = (kennung) => ({ ...CONVERSATION_DONE_WITH_ANALYSIS, conversation_id: kennung, transcript: [...CONVERSATION_DONE_WITH_ANALYSIS.transcript, { role: "user", message: wunschIn(kennung) }] });
const laufendesGespraech = (kennung) => ({ ...CONVERSATION_IN_PROGRESS, conversation_id: kennung });

const LAEUFT = texmlStatus("in-progress");
const BETREIBER = seedCall().tenantId;

const echteZeitInGanzenSekunden = () => Math.floor(Date.parse(isoVor(0)) / MS_JE_SEKUNDE) * MS_JE_SEKUNDE;
const GANZE_SEKUNDE = echteZeitInGanzenSekunden();
const LEITUNG_WEG_UM = isoVor(100, GANZE_SEKUNDE);
const HAENGT_SEIT_VOR_DEM_START = seedCall({
  id: "call_9011_ein_haengt",
  provider: "telnyx",
  direction: "inbound",
  costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
  twilioSid: sidVon("call_9011_ein_haengt"),
  startedAt: isoVor(150, GANZE_SEKUNDE),
  answeredAt: isoVor(150, GANZE_SEKUNDE),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const umgebung = {};
const fertigeGespraeche = new Set();
const abrufeJeGespraech = new Map();
const spaetFertigeGespraeche = new Set();
let jetzt = GANZE_SEKUNDE;

const vor = (sekunden) => isoVor(sekunden, jetzt);

async function stelleAufEchteZeit() {
  jetzt = echteZeitInGanzenSekunden();
  await umgebung.srv.uhr.stellen(isoVor(0, jetzt));
}

async function stelleVor(sekunden) {
  await uhrVorstellen(umgebung.srv, sekunden * MS_JE_SEKUNDE);
  jetzt += sekunden * MS_JE_SEKUNDE;
}

const abrufe = (kennung) => abrufeJeGespraech.get(kennung) ?? 0;

function gespraechBeiElevenLabs(_stand, kennung) {
  abrufeJeGespraech.set(kennung, abrufe(kennung) + 1);
  const spaetFertig = spaetFertigeGespraeche.has(kennung) && abrufe(kennung) >= ABRUFE_BIS_ZUM_ERGEBNIS;
  return spaetFertig || fertigeGespraeche.has(kennung) ? fertigesGespraech(kennung) : laufendesGespraech(kennung);
}

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs({ gespraech: gespraechBeiElevenLabs });
  umgebung.attrappe.antworteSonst(LAEUFT);
  umgebung.attrappe.antworte(HAENGT_SEIT_VOR_DEM_START.twilioSid, texmlBeendet("completed", LEITUNG_WEG_UM));
  umgebung.modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ...nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, kennung: "9011_eingehend", taktMs: TAKT_MS }),
      ANTHROPIC_BASE_URL: umgebung.modell.url,
      ELEVENLABS_RESULT_POLL_MS: String(ERGEBNIS_ABSTAND_S * MS_JE_SEKUNDE),
      AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS),
    },
    seed: seedState({
      tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
      calls: [HAENGT_SEIT_VOR_DEM_START],
    }),
  });
  await stelleAufEchteZeit();
}, START);

after(async () => {
  umgebung.attrappe?.gibFrei(LAEUFT);
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
  await umgebung.modell?.close();
});

const ANRUFE_FRUEHERER_TESTS_SQL = "UPDATE call SET status = 'failed', ended_at = now()::text, billed_at = now()::text WHERE status = 'active' AND id <> $1";

beforeEach(async () => {
  await umgebung.srv.sql(ANRUFE_FRUEHERER_TESTS_SQL, [HAENGT_SEIT_VOR_DEM_START.id]);
  umgebung.attrappe.gibFrei(LAEUFT);
  await stelleAufEchteZeit();
});

const alsIso = (wert) => (wert ? new Date(wert).toISOString() : null);

async function anrufende(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(ENDE_SQL, [callId]);
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    abgehoben: alsIso(zeile.answered_at),
    ende: alsIso(zeile.ended_at),
    minuten: zeile.minuten,
    buchungen: zeile.buchungen,
  };
}

async function spaetestens(bedingung) {
  const signal = AbortSignal.timeout(SPAETESTENS_MS);
  await umgebung.srv.warteBis({ signal }, bedingung, [umgebung.attrappe.ereignisse]).catch((grund) => {
    if (!signal.aborted) throw grund;
  });
}

async function beendet(callId) {
  await spaetestens(async () => (await anrufende(callId)).status !== "active");
  assert.notEqual((await anrufende(callId)).status, "active", `${callId}: Telnyx meldet die Leitung als weg, der Anruf darf nicht auf active stehen bleiben`);
  await umgebung.srv.abschlussAbwarten();
  return anrufende(callId);
}

async function gefragt(callId, mal = 1) {
  const sid = sidVon(callId);
  await spaetestens(() => umgebung.attrappe.gefragt(sid) >= mal);
  assert.equal(umgebung.attrappe.gefragt(sid), mal, `Hermes fragt Telnyx mit GET /v2/texml/Accounts/<Konto>/Calls/${sid}, ob die Leitung noch lebt`);
}

let zaehler = 0;

async function eingehenderAnruf({ abgehobenVor, begonnenVor = abgehobenVor, antwort, verbunden = false, nachlaufVor = null }) {
  const id = `call_9011_ein_${(zaehler += 1)}`;
  umgebung.attrappe.antworte(sidVon(id), antwort);
  const zeile = {
    id,
    tenant_id: BETREIBER,
    gespraech: verbunden ? gespraechVon(id) : null,
    nachlauf: nachlaufVor === null ? null : vor(nachlaufVor),
    begonnen: vor(begonnenVor),
    abgehoben: abgehobenVor === null ? null : vor(abgehobenVor),
    dauer: LANGE_HOECHSTDAUER_S,
  };
  await umgebung.srv.sql(EINGEHEND_SQL, [JSON.stringify([zeile])]);
  return id;
}

function verbundenerAnrufMitErgebnis(felder) {
  fertigeGespraeche.add(gespraechVon(`call_9011_ein_${zaehler + 1}`));
  return eingehenderAnruf({ ...felder, verbunden: true });
}

const NAECHSTE_ABFRAGE_SQL = `SELECT c.status, (extract(epoch FROM f.faellig_um) * 1000)::float8 AS faellig_ms
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'abfrage' WHERE c.id = $1`;

async function naechsteAbfrageFaellig(callId) {
  await spaetestens(async () => {
    const {
      rows: [{ status, faellig_ms: faelligMs }],
    } = await umgebung.srv.sql(NAECHSTE_ABFRAGE_SQL, [callId]);
    return status !== "active" || (faelligMs > jetzt && faelligMs <= jetzt + ERGEBNIS_ABSTAND_S * MS_JE_SEKUNDE);
  });
  await stelleVor(ERGEBNIS_ABSTAND_S);
}

async function eineSpaetereNachfrageHatEinenAnderenAnrufBeendet() {
  await beendet(await eingehenderAnruf({ abgehobenVor: 90, antwort: texmlBeendet("completed", vor(1)) }));
}

async function laeuftWeiter(callId, warum) {
  await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();
  assert.equal((await anrufende(callId)).status, "active", warum);
  assert.equal(umgebung.attrappe.aufgelegt(sidVon(callId)), 0, `${warum}: fuer die Leitung geht kein Auflegebefehl hinaus`);
}

async function imApi(callId) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

async function zeigtErgebnis(callId) {
  await spaetestens(async () => (await imApi(callId)).summary === ZUSAMMENFASSUNG);
  assert.equal((await imApi(callId)).summary, ZUSAMMENFASSUNG, "GET /api/calls/:id zeigt die Zusammenfassung des Gespraechs");
  assert.ok(umgebung.modell.hatGelesen(wunschIn(gespraechVon(callId))), "zusammengefasst wird, was laut ElevenLabs gesprochen wurde");
}

function meldeStatus(callId, status) {
  const roh = new URLSearchParams({ CallSid: sidVon(callId), CallStatus: status, SequenceNumber: String((zaehler += 1)) }).toString();
  const zeit = String(Math.floor(jetzt / MS_JE_SEKUNDE));
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

test("9011 Nachfrage eingehend K1: ein eingehender Anruf, der schon vor dem Start von Hermes haengt und fuer den nie ein Endstatus kommt, endet mit der Endezeit von Telnyx und wird nur bis dahin gebucht", GRENZE, async () => {
  const { id } = HAENGT_SEIT_VOR_DEM_START;
  const ende = await beendet(id);

  assert.equal(ende.status, "completed");
  assert.equal(ende.ende, LEITUNG_WEG_UM, "das Ende ist die von Telnyx genannte Endezeit, nicht der Moment der Nachfrage");
  assert.equal(ende.minuten, 1, "50 s sind eine Minute; die Zeit nach dem Ende der Leitung zahlt der Kunde nicht");
  assert.equal(ende.buchungen, 1);
  assert.ok(umgebung.attrappe.gefragt(sidVon(id)) <= 2, "nach spaetestens zwei Nachfragen ist der Anruf beendet");
  assert.equal((await imApi(id)).endedAt, LEITUNG_WEG_UM, "GET /api/calls/:id zeigt das Ende");
});

for (const status of ["completed", "failed", "busy", "no-answer", "canceled"])
  test(`9011 Nachfrage eingehend K1: nennt Telnyx bei der Nachfrage den Endstatus ${status}, endet der Anruf mit demselben Status und Grund wie bei einer Meldung an /voice/status`, GRENZE, async () => {
    const gemeldet = await eingehenderAnruf({ abgehobenVor: 90, antwort: LAEUFT });
    assert.equal((await meldeStatus(gemeldet, status)).status, HTTP_OK);
    const vergleich = await beendet(gemeldet);

    const endeUm = vor(40);
    const ende = await beendet(await eingehenderAnruf({ abgehobenVor: 90, antwort: texmlBeendet(status, endeUm) }));

    assert.deepEqual({ status: ende.status, grund: ende.grund }, { status: vergleich.status, grund: vergleich.grund });
    assert.equal(ende.ende, endeUm);
    assert.equal(ende.minuten, 1, "gebucht werden die 50 s bis zur Endezeit von Telnyx");
  });

test("9011 Nachfrage eingehend K2: ein mit ElevenLabs verbundener Anruf, fuer den nie ein Endstatus kommt, endet mit der Endezeit von Telnyx und zeigt das Ergebnis des Gespraechs", GRENZE, async () => {
  const endeUm = vor(40);
  const id = await verbundenerAnrufMitErgebnis({ abgehobenVor: 90, antwort: texmlBeendet("completed", endeUm) });
  const ende = await beendet(id);

  assert.equal(ende.status, "completed");
  assert.equal(ende.ende, endeUm, "das Ende ist die von Telnyx genannte Endezeit, nicht der Moment der Nachfrage");
  assert.deepEqual([ende.minuten, ende.buchungen], [1, 1]);
  await zeigtErgebnis(id);
});

for (const [fall, meldeEndstatus] of [
  ["kommt der Endstatus erst nach der Nachfrage", async (id) => assert.equal((await meldeStatus(id, "completed")).status, HTTP_OK)],
  ["kommt der Endstatus nie", async () => {}],
])
  test(`9011 Nachfrage eingehend K2: hat der Anrufer eben erst aufgelegt und wertet ElevenLabs das Gespraech noch aus, wartet Hermes auf das Ergebnis; ${fall}, zeigt der Anruf es trotzdem und endet mit der Endezeit von Telnyx`, GRENZE, async () => {
    const endeUm = vor(3);
    const id = await eingehenderAnruf({ abgehobenVor: 62, antwort: texmlBeendet("completed", endeUm), verbunden: true });
    spaetFertigeGespraeche.add(gespraechVon(id));
    await gefragt(id);
    await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();
    await meldeEndstatus(id);

    for (let abruf = 1; abruf < ABRUFE_BIS_ZUM_ERGEBNIS; abruf += 1) await naechsteAbfrageFaellig(id);
    const ende = await beendet(id);
    await zeigtErgebnis(id);
    assert.equal(ende.status, "completed");
    assert.equal(ende.ende, endeUm, "das Ende ist die Endezeit von Telnyx, nicht der Moment der Nachfrage oder des Ergebnisses");
    assert.deepEqual([ende.minuten, ende.buchungen], [1, 1], "59 s sind eine Minute, das Warten auf das Ergebnis zahlt der Kunde nicht");
  });

test("9011 Nachfrage eingehend K2: hat der Anrufer eben erst aufgelegt und liefert ElevenLabs kein Ergebnis, endet der Anruf nach spaetestens zwei Nachfragen mit der Endezeit von Telnyx", GRENZE, async () => {
  const endeUm = vor(3);
  const id = await eingehenderAnruf({ abgehobenVor: 62, antwort: texmlBeendet("completed", endeUm), verbunden: true });
  await gefragt(id);
  await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();
  await stelleVor(NACHFRAGE_ABSTAND_S);
  const ende = await beendet(id);

  assert.equal(ende.ende, endeUm);
  assert.deepEqual([ende.minuten, ende.buchungen], [1, 1]);
  assert.ok(umgebung.attrappe.gefragt(sidVon(id)) <= 2, "nach spaetestens zwei Nachfragen ist der Anruf beendet");
});

test("9011 Nachfrage eingehend K2: ist die Leitung eines verbundenen Anrufs schon seit ueber zehn Minuten weg, zeigt der Anruf trotzdem das Ergebnis des Gespraechs und endet mit der Endezeit von Telnyx", GRENZE, async () => {
  const endeUm = vor(900);
  const id = await verbundenerAnrufMitErgebnis({ abgehobenVor: 950, antwort: texmlBeendet("completed", endeUm) });
  const ende = await beendet(id);

  assert.deepEqual([ende.status, ende.grund], ["completed", null]);
  assert.equal(ende.ende, endeUm);
  assert.deepEqual([ende.minuten, ende.buchungen], [1, 1]);
  await zeigtErgebnis(id);
});

for (const status of ["failed", "canceled"])
  for (const [wann, endeVor] of [
    ["eben erst", 3],
    ["schon vor ueber einer Minute", 100],
  ])
    test(`9011 Nachfrage eingehend K2: endete die Leitung eines verbundenen Anrufs ${wann} und nennt Telnyx dafuer ${status}, zaehlt das gefuehrte Gespraech; Status, Grund und Ergebnis sind dieselben wie bei einer Meldung an /voice/status`, GRENZE, async () => {
      const gemeldet = await verbundenerAnrufMitErgebnis({ abgehobenVor: 200, antwort: LAEUFT });
      assert.equal((await meldeStatus(gemeldet, status)).status, HTTP_OK);
      const vergleich = await beendet(gemeldet);
      await zeigtErgebnis(gemeldet);

      const endeUm = vor(endeVor);
      const id = await verbundenerAnrufMitErgebnis({ abgehobenVor: 200, antwort: texmlBeendet(status, endeUm) });
      const ende = await beendet(id);

      assert.deepEqual({ status: ende.status, grund: ende.grund }, { status: vergleich.status, grund: vergleich.grund });
      assert.equal(ende.ende, endeUm);
      assert.equal(ende.buchungen, 1);
      await zeigtErgebnis(id);
    });

for (const [fall, endeVor] of [
  ["nennt Telnyx eine spaetere Endezeit, gilt der Beginn des Nachlaufs", 90],
  ["nennt Telnyx eine fruehere Endezeit, gilt die Endezeit von Telnyx", 170],
])
  test(`9011 Nachfrage eingehend K3: hat Hermes den Endstatus eines verbundenen Anrufs vor ueber einer Minute vermerkt und ihn dann nicht beendet (etwa nach einem Absturz), endet er durch die Nachfrage; ${fall}`, GRENZE, async () => {
    const nachlaufVor = 110;
    const erwartet = vor(Math.max(nachlaufVor, endeVor));
    const id = await verbundenerAnrufMitErgebnis({ abgehobenVor: 200, nachlaufVor, antwort: texmlBeendet("completed", vor(endeVor)) });
    const ende = await beendet(id);

    assert.equal(ende.status, "completed");
    assert.equal(ende.ende, erwartet, "von zwei bekannten Endezeiten gilt die fruehere, der Kunde zahlt nie ueber das Ende seiner Leitung hinaus");
    assert.equal(ende.buchungen, 1);
    await zeigtErgebnis(id);
  });

const NACHLAUF_SQL = "SELECT el_nachlauf_started_at FROM call WHERE id = $1";

test("9011 Nachfrage eingehend K4: ist der Endstatus eines verbundenen Anrufs gerade erst angekommen, beendet die Nachfrage ihn nicht, sondern Hermes wartet auf das Ergebnis von ElevenLabs", GRENZE, async () => {
  const id = await eingehenderAnruf({ abgehobenVor: 90, antwort: KEINE_ANTWORT, verbunden: true });
  await gefragt(id);
  assert.equal((await meldeStatus(id, "completed")).status, HTTP_OK);
  const nachlauf = async () => {
    const {
      rows: [zeile],
    } = await umgebung.srv.sql(NACHLAUF_SQL, [id]);
    return alsIso(zeile.el_nachlauf_started_at);
  };
  await spaetestens(async () => (await nachlauf()) !== null);
  const leitungsende = await nachlauf();
  assert.notEqual(leitungsende, null, "Vorbedingung: Hermes hat den Endstatus vermerkt und wartet auf das Ergebnis");

  umgebung.attrappe.gibFrei(texmlBeendet("completed", vor(1)));
  await laeuftWeiter(id, "das Ergebnis von ElevenLabs steht noch aus");

  fertigeGespraeche.add(gespraechVon(id));
  await naechsteAbfrageFaellig(id);
  const ende = await beendet(id);
  assert.equal(ende.status, "completed");
  assert.equal(ende.ende, leitungsende);
  assert.deepEqual([ende.minuten, ende.buchungen], [2, 1]);
  await zeigtErgebnis(id);
});

test("9011 Nachfrage eingehend K5: ein eingehender Anruf ohne gespeicherte Abhebezeit wird sofort abgefragt, endet mit der Endezeit von Telnyx und kostet keine Minute", GRENZE, async () => {
  const endeUm = vor(5);
  const ende = await beendet(await eingehenderAnruf({ abgehobenVor: null, begonnenVor: 20, antwort: texmlBeendet("completed", endeUm) }));

  assert.equal(ende.status, "completed");
  assert.equal(ende.ende, endeUm);
  assert.equal(ende.minuten, 0);
});

for (const status of ["ringing", "in-progress"])
  test(`9011 Nachfrage eingehend K6: ein Anruf, der seit 2 h 5 min laeuft und den Telnyx als ${status} meldet, laeuft weiter`, GRENZE, async () => {
    const id = await eingehenderAnruf({ abgehobenVor: ZWEI_STUNDEN_FUENF_MINUTEN_S, antwort: texmlStatus(status), verbunden: true });
    await gefragt(id);
    await laeuftWeiter(id, "die Leitung lebt, das Alter beendet kein Gespraech");
    await stelleVor(NACHFRAGE_ABSTAND_S);
    await gefragt(id, 2);
    await laeuftWeiter(id, "die Leitung lebt, das Alter beendet kein Gespraech");
  });

const LEITUNG_WEG_OHNE_ZEITPUNKT = [
  ["404", TEXML_UNBEKANNT],
  ["completed ohne end_time", texmlStatus("completed")],
  ["completed mit unlesbarem end_time", texmlMitEndezeitText("completed", "gestern")],
];

for (const [antwort, wie] of LEITUNG_WEG_OHNE_ZEITPUNKT) {
  test(`9011 Nachfrage eingehend K7: antwortet Telnyx in der ersten Minute nach dem Abheben mit ${antwort}, laeuft der Anruf weiter und endet erst mit der naechsten klaren Antwort`, GRENZE, async () => {
    const id = await eingehenderAnruf({ abgehobenVor: 30, antwort: wie });
    await gefragt(id);
    await laeuftWeiter(id, "in der ersten Minute kann Telnyx eine lebende Leitung noch nicht kennen");

    const endeUm = vor(-20);
    umgebung.attrappe.antworte(sidVon(id), texmlBeendet("completed", endeUm));
    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);
    assert.equal(ende.ende, endeUm);
    assert.equal(ende.minuten, 1);
  });

  test(`9011 Nachfrage eingehend K7: lebte die Leitung bei der ersten Nachfrage und antwortet Telnyx eine Minute spaeter mit ${antwort}, endet der Anruf mit der letzten Nachfrage, bei der sie lebte, und die Leitung wird aufgelegt`, GRENZE, async () => {
    const id = await eingehenderAnruf({ abgehobenVor: 90, antwort: LAEUFT });
    await gefragt(id);
    await laeuftWeiter(id, "die Leitung lebt");
    const lebteZuletzt = vor(0);

    umgebung.attrappe.antworte(sidVon(id), wie);
    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);

    assert.equal(ende.status, "completed");
    assert.equal(ende.ende, lebteZuletzt, "das Ende ist die letzte Nachfrage mit lebender Leitung");
    assert.equal(ende.minuten, 2, "90 s bis zur letzten lebenden Nachfrage sind zwei Minuten, nicht drei bis zur Antwort");
    await spaetestens(() => umgebung.attrappe.aufgelegt(sidVon(id)) >= 1);
    assert.ok(umgebung.attrappe.aufgelegt(sidVon(id)) >= 1, "fuer die gefragte Leitung geht ein Auflegebefehl hinaus");
    assert.deepEqual(await anrufende(id), ende, "die Antwort auf das Auflegen aendert das Ende nicht mehr");
  });
}

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

test("9012 Nachfrage eingehend: meldet Telnyx die Leitung als completed ohne Endezeit und nimmt das Auflegen danach nur mit 200 an, geht kein zweiter Auflegebefehl hinaus", GRENZE, async () => {
  const id = await eingehenderAnruf({ abgehobenVor: 90, antwort: texmlStatus("completed") });
  await beendet(id);
  await spaetestens(() => umgebung.attrappe.aufgelegt(sidVon(id)) >= 1);
  await verstrichen(DREI_WIEDERHOLUNGEN_MS);
  assert.equal(umgebung.attrappe.aufgelegt(sidVon(id)), 1, "die Leitung ist laut Telnyx beendet, Hermes darf sie nicht endlos weiter auflegen und als belegt zaehlen");
});

test("9011 Nachfrage eingehend K7: kennt Telnyx die Leitung eines verbundenen Anrufs nicht mehr, endet er mit der letzten Nachfrage, bei der sie lebte, und zeigt das Ergebnis des Gespraechs", GRENZE, async () => {
  const id = await verbundenerAnrufMitErgebnis({ abgehobenVor: 90, antwort: LAEUFT });
  await gefragt(id);
  await laeuftWeiter(id, "die Leitung lebt");
  const lebteZuletzt = vor(0);

  umgebung.attrappe.antworte(sidVon(id), TEXML_UNBEKANNT);
  await stelleVor(NACHFRAGE_ABSTAND_S);
  const ende = await beendet(id);

  assert.equal(ende.ende, lebteZuletzt);
  assert.deepEqual([ende.minuten, ende.buchungen], [2, 1]);
  await zeigtErgebnis(id);
});

for (const [fall, zeiten] of [
  ["auf dem Abheben", { abgehobenVor: 90 }],
  ["ohne gespeicherte Abhebezeit auf seinem Beginn", { abgehobenVor: null, begonnenVor: 90 }],
])
  test(`9011 Nachfrage eingehend K7: hat Hermes die Leitung nie lebend gesehen und kennt Telnyx sie nach mehr als einer Minute nicht, endet der Anruf ${fall} und kostet keine Minute`, GRENZE, async () => {
    const erwartet = vor(90);
    const ende = await beendet(await eingehenderAnruf({ ...zeiten, antwort: TEXML_UNBEKANNT }));
    assert.equal(ende.ende, erwartet);
    assert.equal(ende.minuten, 0);
  });

for (const [fall, wie] of [
  ["gar nicht (Zeitueberschreitung)", KEINE_ANTWORT],
  ["mit 429", fehler(429, "10011")],
  ["mit 500", fehler(500)],
  ["mit 503", fehler(503)],
  ["mit 401", fehler(401, "10009")],
  ["mit 403", fehler(403, "10010")],
  ["mit einem Text, der kein JSON ist", KEIN_JSON],
  ["mit 200 ohne Status", TEXML_OHNE_STATUS],
  ["mit einem Status, den Hermes nicht kennt", texmlBeendet("paused", GANZE_SEKUNDE)],
])
  test(`9011 Nachfrage eingehend K8: antwortet Telnyx ${fall}, laeuft der Anruf weiter und endet erst mit der naechsten klaren Antwort`, GRENZE, async () => {
    const id = await eingehenderAnruf({ abgehobenVor: 90, antwort: wie });
    await gefragt(id);
    if (wie.haelt) await stelleVor(TELNYX_FRIST_UEBERSCHRITTEN_S);
    await laeuftWeiter(id, "ohne klare Antwort von Telnyx endet nichts");

    const endeUm = vor(10);
    umgebung.attrappe.antworte(sidVon(id), texmlBeendet("completed", endeUm));
    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);
    assert.equal(ende.status, "completed");
    assert.equal(ende.ende, endeUm, "nach der klaren Antwort gilt die Endezeit von Telnyx");
    assert.equal(ende.minuten, 2);
  });

for (const [art, lege, abschlussGespeichert] of [
  ["nicht verbundenen", eingehenderAnruf, async () => {}],
  ["verbundenen", verbundenerAnrufMitErgebnis, zeigtErgebnis],
])
  test(`9011 Nachfrage eingehend K9: kommt der Endstatus eines ${art} Anrufs erst nach dem Ende durch die Nachfrage, bekommt Telnyx 200, und Status, Ergebnis, Ende und Minuten bleiben gleich`, GRENZE, async () => {
    const id = await lege({ abgehobenVor: 90, antwort: texmlBeendet("completed", vor(40)) });
    const ende = await beendet(id);
    await abschlussGespeichert(id);
    const sicht = await imApi(id);

    assert.equal((await meldeStatus(id, "failed")).status, HTTP_OK);
    await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();

    assert.deepEqual(await anrufende(id), ende);
    const danach = await imApi(id);
    assert.deepEqual([danach.status, danach.endedAt, danach.summary, danach.failureReason], [sicht.status, sicht.endedAt, sicht.summary, sicht.failureReason]);
  });

test("9011 Nachfrage eingehend: nennt Telnyx eine Endezeit in der Zukunft, endet der Anruf spaetestens jetzt", GRENZE, async () => {
  const ende = await beendet(await eingehenderAnruf({ abgehobenVor: 90, antwort: texmlBeendet("completed", vor(-3_600)) }));
  assert.equal(ende.ende, vor(0));
  assert.equal(ende.minuten, 2, "gebucht wird nie ueber den Moment der Nachfrage hinaus");
});

const AUFLEGEN_OFFEN_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, gewollt_um, faellig_um, lease_bis, versuche)
  VALUES ($1, 'texml', 'telnyx', $2, $3, $4, now(), NULL, 0)`;

test("9011 Nachfrage eingehend: will Hermes einen verbundenen Anruf auflegen und kennt Telnyx dessen Leitung dabei nicht mehr, endet der Anruf mit dem Zeitpunkt dieses Wunsches und zeigt das Ergebnis des Gespraechs", GRENZE, async () => {
  const id = await verbundenerAnrufMitErgebnis({ abgehobenVor: 90, antwort: LAEUFT });
  umgebung.attrappe.antworteAufAuflegen(sidVon(id), TEXML_UNBEKANNT);
  const gewolltUm = vor(20);
  await umgebung.srv.sql(AUFLEGEN_OFFEN_SQL, [sidVon(id), id, BETREIBER, gewolltUm]);
  const ende = await beendet(id);

  assert.equal(ende.status, "completed");
  assert.equal(ende.ende, gewolltUm);
  assert.deepEqual([ende.minuten, ende.buchungen], [2, 1]);
  await zeigtErgebnis(id);
});
