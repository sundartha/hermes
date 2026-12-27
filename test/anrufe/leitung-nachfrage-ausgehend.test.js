import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { CONVERSATION_DONE_WITH_ANALYSIS } from "../fixtures/elevenlabs-conversations.js";
import { lesenDesAnrufsScheitertEinmal } from "./datenbank-stoerung.js";
import {
  BEENDET_OHNE_ZEIT, ENDE_SQL, KEINE_ANTWORT, KEIN_JSON, LEBT, OHNE_ANGABE, VERBUNDEN_SQL,
  beendetUm, calleeVon, elVon, fehler, lebtLaut, nachfrageUmgebung, starteTelnyxUndElevenLabs, unbekannt,
} from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const SPAETESTENS_MS = 10_000;
const TAKT_MS = 50;
const AUFLEGEN_ERNEUT_MS = 300;
const VIELE_TAKTE_MS = 40 * TAKT_MS;
const HOECHSTENS_GLEICHZEITIG = 20;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const MS_JE_SEKUNDE = 1_000;
const NACHFRAGE_ABSTAND_S = 61;
const TELNYX_FRIST_UEBERSCHRITTEN_S = 10;
const ZWEI_STUNDEN_FUENF_MINUTEN_S = 7_500;
const LANGE_HOECHSTDAUER_S = 36_000;
const UNBEKANNT_CODE = "90015";
const SCHON_BEENDET_CODE = "90018";
const ZUSAMMENFASSUNG = "Termin am Donnerstag vereinbart.";

const BETREIBER = seedCall().tenantId;
const ANDERER_KUNDE = "t_9011_anderer_kunde";

const vorDemStart = (id, felder) =>
  seedCall({
    id,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    callControlId: calleeVon(id),
    elCallControlId: elVon(id),
    maxDurationS: LANGE_HOECHSTDAUER_S,
    ...felder,
  });

const HAENGT_SEIT_VOR_DEM_START = vorDemStart("call_9011_haengt", {
  startedAt: isoVor(160),
  answeredAt: isoVor(150),
  bridgedAt: isoVor(145),
  elevenlabsConversationId: "conv_9011_haengt",
});
const LEITUNG_WEG_UM = isoVor(100);

const umgebung = {};
let jetzt = 0;

const vor = (sekunden) => isoVor(sekunden, jetzt);

async function stelleVor(sekunden) {
  await uhrVorstellen(umgebung.srv, sekunden * MS_JE_SEKUNDE);
  jetzt += sekunden * MS_JE_SEKUNDE;
}

before(async () => {
  const haengendeLeitung = calleeVon(HAENGT_SEIT_VOR_DEM_START.id);
  umgebung.attrappe = await starteTelnyxUndElevenLabs({
    gespraech: ({ abfragen }) => (abfragen.includes(haengendeLeitung) ? CONVERSATION_DONE_WITH_ANALYSIS : { status: "processing" }),
  });
  umgebung.attrappe.antworte(haengendeLeitung, beendetUm(LEITUNG_WEG_UM));
  umgebung.modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ...nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, kennung: "9011_nachfrage", taktMs: TAKT_MS }),
      ANTHROPIC_BASE_URL: umgebung.modell.url,
      FRISTEN_LIMIT_JE_MANDANT: "1",
      AUFLEGEN_ERNEUT_MS: String(AUFLEGEN_ERNEUT_MS),
      MAX_CALLS_PER_HOUR: "1000",
    },
    seed: seedState({
      tenants: [
        { id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME },
        { id: ANDERER_KUNDE, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME, ...kontingentSaat() },
      ],
      calls: [HAENGT_SEIT_VOR_DEM_START],
    }),
  });
  await umgebung.srv.uhr.anhalten();
  const beginn = isoVor(0);
  await umgebung.srv.uhr.stellen(beginn);
  jetzt = Date.parse(beginn);
}, START);

after(async () => {
  umgebung.attrappe?.gibFrei(OHNE_ANGABE);
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
  await umgebung.modell?.close();
});

const ANRUFE_FRUEHERER_TESTS_SQL = "UPDATE call SET status = 'failed', ended_at = now()::text, billed_at = now()::text WHERE status = 'active' AND id <> $1";

beforeEach(async () => {
  umgebung.attrappe.antworteSonst(OHNE_ANGABE);
  await umgebung.srv.sql(ANRUFE_FRUEHERER_TESTS_SQL, [HAENGT_SEIT_VOR_DEM_START.id]);
  umgebung.attrappe.gibFrei(OHNE_ANGABE);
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
    verbunden: zeile.bridged_at !== null,
    leitung: zeile.call_control_id,
    elLeitung: zeile.el_call_control_id,
  };
}

async function spaetestens(bedingung, ms = SPAETESTENS_MS) {
  const signal = AbortSignal.timeout(ms);
  await umgebung.srv.warteBis({ signal }, bedingung, [umgebung.attrappe.ereignisse]).catch((grund) => {
    if (!signal.aborted) throw grund;
  });
}

async function beendet(callId) {
  await spaetestens(async () => (await anrufende(callId)).status !== "active");
  const ende = await anrufende(callId);
  assert.notEqual(ende.status, "active", `${callId}: Telnyx meldet die Leitung als weg, der Anruf darf nicht auf active stehen bleiben`);
  return ende;
}

async function gefragt(callId, mal = 1) {
  const leitung = calleeVon(callId);
  await spaetestens(() => umgebung.attrappe.gefragt(leitung) >= mal);
  assert.equal(umgebung.attrappe.gefragt(leitung), mal, `Hermes fragt Telnyx mit GET /v2/calls/${leitung}, ob die Leitung noch lebt`);
}

const zeile = ({ id, tenantId = BETREIBER, abgehobenVor, dauerS = LANGE_HOECHSTDAUER_S }) => ({
  id,
  tenant_id: tenantId,
  begonnen: vor(abgehobenVor + 5),
  abgehoben: vor(abgehobenVor),
  verbunden: vor(abgehobenVor),
  dauer: dauerS,
});

const legeAn = (zeilen) => umgebung.srv.sql(VERBUNDEN_SQL, [JSON.stringify(zeilen)]);

let zaehler = 0;

async function verbundenerAnruf({ abgehobenVor, antwort }) {
  const id = `call_9011_n${(zaehler += 1)}`;
  umgebung.attrappe.antworte(calleeVon(id), antwort);
  await legeAn([zeile({ id, abgehobenVor })]);
  return id;
}

async function eineSpaetereNachfrageHatEinenAnderenAnrufBeendet() {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: beendetUm(vor(1)) });
  await beendet(id);
}

async function laeuftWeiter(callId, warum) {
  await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();
  assert.equal((await anrufende(callId)).status, "active", warum);
  assert.equal(umgebung.attrappe.aufgelegt(calleeVon(callId)), 0, `${warum}: fuer die Leitung geht kein Auflegebefehl hinaus`);
}

async function imApi(callId) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

function sende(callId, ereignis, leitung = calleeVon(callId)) {
  const vollstaendigAbgespielt = ereignis === "call.playback.ended" ? { status: "completed" } : {};
  const roh = JSON.stringify({ data: { id: `evt-9011-n${(zaehler += 1)}`, event_type: ereignis, payload: { call_control_id: leitung, hangup_cause: "normal_clearing", ...vollstaendigAbgespielt } } });
  const zeit = String(Math.floor(jetzt / MS_JE_SEKUNDE));
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

test("9011 Nachfrage K1: ein verbundener Anruf, der schon vor dem Start von Hermes haengt und fuer den nie call.hangup kommt, endet mit der Endezeit von Telnyx, wird nur bis dahin gebucht und zeigt sein Ergebnis", GRENZE, async () => {
  const { id } = HAENGT_SEIT_VOR_DEM_START;
  const ende = await beendet(id);

  assert.equal(ende.status, "completed", "das Gespraech war verbunden und ist regulaer zu Ende");
  assert.equal(ende.ende, LEITUNG_WEG_UM, "das Ende ist die von Telnyx genannte Endezeit, nicht der Moment der Nachfrage");
  assert.equal(ende.minuten, 1, "50 s Gespraech sind eine Minute; die Zeit nach dem Ende der Leitung zahlt der Kunde nicht");
  assert.ok(umgebung.attrappe.gefragt(calleeVon(id)) <= 2, "nach spaetestens zwei Nachfragen ist der Anruf beendet");
  await spaetestens(() => umgebung.attrappe.aufgelegt(elVon(id)) >= 1);
  assert.ok(umgebung.attrappe.aufgelegt(elVon(id)) >= 1, "die ElevenLabs-Leitung bekommt einen Auflegebefehl");

  await spaetestens(async () => (await imApi(id)).summary === ZUSAMMENFASSUNG);
  const sicht = await imApi(id);
  assert.equal(sicht.status, "completed", "GET /api/calls/:id zeigt das Ende");
  assert.equal(sicht.endedAt, LEITUNG_WEG_UM);
  assert.equal(sicht.summary, ZUSAMMENFASSUNG, "GET /api/calls/:id zeigt das Ergebnis des Gespraechs");
});

for (const [antwort, wie] of [
  [`422/${UNBEKANNT_CODE}`, unbekannt(UNBEKANNT_CODE)],
  [`422/${SCHON_BEENDET_CODE}`, unbekannt(SCHON_BEENDET_CODE)],
  ["is_alive false ohne end_time", BEENDET_OHNE_ZEIT],
])
  test(`9011 Nachfrage K2: lebte die Leitung bei der ersten Nachfrage und antwortet Telnyx eine Minute spaeter mit ${antwort}, endet der Anruf mit der letzten Nachfrage, bei der sie lebte, und die Leitung wird aufgelegt`, GRENZE, async () => {
    const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: LEBT });
    await gefragt(id);
    await laeuftWeiter(id, "die Leitung lebt");
    const lebteZuletzt = vor(0);

    umgebung.attrappe.antworte(calleeVon(id), wie);
    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);

    assert.equal(ende.ende, lebteZuletzt, "das Ende ist die letzte Nachfrage mit lebender Leitung");
    assert.equal(ende.minuten, 2, "90 s bis zur letzten lebenden Nachfrage sind zwei Minuten, nicht drei bis zur Antwort 'unbekannt'");
    await spaetestens(() => umgebung.attrappe.aufgelegt(calleeVon(id)) >= 1);
    assert.ok(umgebung.attrappe.aufgelegt(calleeVon(id)) >= 1, "fuer die gefragte Leitung geht ein Auflegebefehl hinaus");
    assert.deepEqual(await anrufende(id), ende, "die Antwort auf das Auflegen aendert das Ende nicht mehr");
  });

const OFFENES_AUFLEGEN_SQL = "SELECT count(*)::int AS anzahl FROM leitung_auflegen WHERE leitung = $1";

async function auflegenOffen(leitung) {
  const { rows } = await umgebung.srv.sql(OFFENES_AUFLEGEN_SQL, [leitung]);
  return rows[0].anzahl > 0;
}

test("9229 Nachfrage: nimmt Telnyx das Auflegen nach einer Nachfrage an, ohne es zu bestaetigen, legt Hermes wieder auf, bis Telnyx die Leitung nicht mehr kennt, und Status, Ende und Minuten bleiben gleich", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: LEBT });
  const leitung = calleeVon(id);
  await gefragt(id);
  await laeuftWeiter(id, "die Leitung lebt");

  umgebung.attrappe.antworte(leitung, BEENDET_OHNE_ZEIT);
  await stelleVor(NACHFRAGE_ABSTAND_S);
  const ende = await beendet(id);

  await spaetestens(() => umgebung.attrappe.aufgelegt(leitung) >= 2);
  assert.ok(umgebung.attrappe.aufgelegt(leitung) >= 2, `ohne Bestaetigung geht der Auflegebefehl noch einmal hinaus (gezaehlt: ${umgebung.attrappe.aufgelegt(leitung)})`);

  umgebung.attrappe.antworte(leitung, unbekannt(UNBEKANNT_CODE));
  await spaetestens(async () => !(await auflegenOffen(leitung)));
  assert.equal(await auflegenOffen(leitung), false, "kennt Telnyx die Leitung nicht mehr, ist das Auflegen erledigt");
  assert.deepEqual(await anrufende(id), ende, "das wiederholte Auflegen aendert Status, Ende und Minuten nicht");
});

for (const [antwort, wie] of [
  [`422/${UNBEKANNT_CODE}`, unbekannt(UNBEKANNT_CODE)],
  ["is_alive false ohne end_time", BEENDET_OHNE_ZEIT],
  ["is_alive false mit unlesbarem end_time", beendetUm("gestern")],
])
  test(`9011 Nachfrage K3: hat Hermes die Leitung nie lebend gesehen und antwortet Telnyx spaeter als eine Minute nach dem Abheben mit ${antwort}, endet der Anruf auf dem Abheben und kostet keine Minute`, GRENZE, async () => {
    const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: wie });
    const ende = await beendet(id);

    assert.equal(ende.ende, ende.abgehoben, "ohne eine lebende Nachfrage ist nur das Abheben sicher");
    assert.equal(ende.minuten, 0);
  });

for (const [antwort, wie] of [
  [`422/${UNBEKANNT_CODE}`, unbekannt(UNBEKANNT_CODE)],
  ["is_alive false ohne end_time", BEENDET_OHNE_ZEIT],
])
  test(`9011 Nachfrage K4: antwortet Telnyx in der ersten Minute nach dem Abheben mit ${antwort}, laeuft der Anruf weiter und endet erst mit der naechsten klaren Antwort`, GRENZE, async () => {
    const id = await verbundenerAnruf({ abgehobenVor: 30, antwort: wie });
    await gefragt(id);
    await laeuftWeiter(id, "in der ersten Minute kann Telnyx eine lebende Leitung noch nicht kennen");

    const endeUm = vor(-20);
    umgebung.attrappe.antworte(calleeVon(id), beendetUm(endeUm));
    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);

    assert.equal(ende.ende, endeUm);
    assert.equal(ende.minuten, 1);
  });

for (const [fall, wie] of [
  ["gar nicht (Zeitueberschreitung)", KEINE_ANTWORT],
  ["mit 429", fehler(429, "10011")],
  ["mit 500", fehler(500)],
  ["mit 503", fehler(503)],
  ["mit 401", fehler(401, "10009")],
  ["mit 403", fehler(403, "10010")],
  ["mit 404", fehler(404, "10005")],
  ["mit einem Text, der kein JSON ist", KEIN_JSON],
  ["mit 200 ohne is_alive", OHNE_ANGABE],
  ["mit is_alive als Text", lebtLaut("false")],
])
  test(`9011 Nachfrage K5: antwortet Telnyx ${fall}, laeuft der Anruf weiter und endet erst mit der naechsten klaren Antwort`, GRENZE, async () => {
    const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: wie });
    await gefragt(id);
    if (wie.haelt) await stelleVor(TELNYX_FRIST_UEBERSCHRITTEN_S);
    await laeuftWeiter(id, "ohne klare Antwort von Telnyx endet nichts");

    const endeUm = vor(10);
    umgebung.attrappe.antworte(calleeVon(id), beendetUm(endeUm));
    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);

    assert.equal(ende.status, "completed");
    assert.equal(ende.ende, endeUm, "nach der klaren Antwort gilt die Endezeit von Telnyx");
    assert.equal(ende.minuten, 2);
  });

test("9011 Nachfrage K5: eine unklare Antwort zaehlt nicht als lebend: lebt, dann 500, dann unbekannt endet auf der Nachfrage, bei der die Leitung lebte", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: LEBT });
  await gefragt(id);
  await laeuftWeiter(id, "die Leitung lebt");
  const lebteZuletzt = vor(0);

  umgebung.attrappe.antworte(calleeVon(id), fehler(500));
  await stelleVor(NACHFRAGE_ABSTAND_S);
  await gefragt(id, 2);
  await laeuftWeiter(id, "ohne klare Antwort von Telnyx endet nichts");

  umgebung.attrappe.antworte(calleeVon(id), unbekannt(UNBEKANNT_CODE));
  await stelleVor(NACHFRAGE_ABSTAND_S);
  assert.equal((await beendet(id)).ende, lebteZuletzt);
});

const KLINGELND_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile, call_control_id, started_at)
  VALUES ($1, $2, 'token-klingelnd', 'outbound', 'active', 'telnyx', $3, $4, $5)`;

test("9011 Nachfrage K6: ein gewaehlter, noch nicht abgehobener Anruf laeuft weiter und wird nicht abgefragt, obwohl Telnyx fuer ihn is_alive false meldet", GRENZE, async () => {
  const id = "call_9011_klingelt";
  umgebung.attrappe.antworte(calleeVon(id), beendetUm(vor(5)));
  await umgebung.srv.sql(KLINGELND_SQL, [id, BETREIBER, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, calleeVon(id), vor(10)]);

  await laeuftWeiter(id, "es klingelt noch");
  await stelleVor(NACHFRAGE_ABSTAND_S);
  await laeuftWeiter(id, "es klingelt noch");
  assert.equal(umgebung.attrappe.gefragt(calleeVon(id)), 0, "vor dem Abheben sagt is_alive nichts aus, deshalb fragt Hermes nicht");
});

test("9011 Nachfrage K7: ein Gespraech, das seit 2 h 5 min laeuft und dessen Leitung laut Telnyx lebt, laeuft weiter", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: ZWEI_STUNDEN_FUENF_MINUTEN_S, antwort: LEBT });
  await gefragt(id);
  await laeuftWeiter(id, "die Leitung lebt, das Alter beendet kein Gespraech");
  await stelleVor(NACHFRAGE_ABSTAND_S);
  await gefragt(id, 2);
  await laeuftWeiter(id, "die Leitung lebt, das Alter beendet kein Gespraech");
});

test("9011 Nachfrage K8: nach einer Antwort fragt Hermes dieselbe Leitung fruehestens nach einer Minute wieder", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: LEBT });
  await gefragt(id);
  await stelleVor(50);
  await laeuftWeiter(id, "die Leitung lebt");
  assert.equal(umgebung.attrappe.gefragt(calleeVon(id)), 1, "50 s nach der ersten Nachfrage ist noch keine zweite faellig");
  await stelleVor(NACHFRAGE_ABSTAND_S - 50);
  await gefragt(id, 2);
});

test("9011 Nachfrage K9: hundert laufende Anrufe eines Kunden, auf die Telnyx noch nicht geantwortet hat, halten das Ende eines anderen Kunden nicht auf, und alle werden binnen einer Minute genau einmal gefragt", GRENZE, async () => {
  const viele = Array.from({ length: 100 }, (_leer, nr) => `call_9011_a_viele_${String(nr).padStart(3, "0")}`);
  const anderer = "call_9011_z_anderer_kunde";
  const endeUm = vor(30);
  for (const id of viele) umgebung.attrappe.antworte(calleeVon(id), KEINE_ANTWORT);
  umgebung.attrappe.antworte(calleeVon(anderer), beendetUm(endeUm));
  await legeAn([...viele.map((id) => zeile({ id, abgehobenVor: 300 })), zeile({ id: anderer, tenantId: ANDERER_KUNDE, abgehobenVor: 90 })]);

  const ende = await beendet(anderer);
  assert.equal(ende.ende, endeUm, "der Anruf des anderen Kunden endet mit der Endezeit von Telnyx");
  assert.ok(umgebung.attrappe.offen().length > 0, "Vorbedingung: Telnyx haelt die Antworten fuer den Kunden mit vielen Anrufen noch zurueck");

  for (const id of viele) umgebung.attrappe.antworte(calleeVon(id), LEBT);
  umgebung.attrappe.gibFrei(LEBT);
  await spaetestens(() => viele.every((id) => umgebung.attrappe.gefragt(calleeVon(id)) >= 1));
  await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();
  assert.deepEqual(
    viele.filter((id) => umgebung.attrappe.gefragt(calleeVon(id)) !== 1),
    [],
    "jede der hundert Leitungen wird in dieser Minute genau einmal gefragt",
  );
});

test("9011 Nachfrage K10: antwortet Telnyx auf Abfragen gar nicht, endet ein Anruf mit abgelaufener Hoechstdauer trotzdem", GRENZE, async () => {
  umgebung.attrappe.antworteSonst(KEINE_ANTWORT);
  const haengend = await verbundenerAnruf({ abgehobenVor: 90, antwort: KEINE_ANTWORT });
  await gefragt(haengend);

  const abgelaufen = "call_9011_hoechstdauer";
  await legeAn([{ ...zeile({ id: abgelaufen, abgehobenVor: 0, dauerS: 60 }), begonnen: isoVor(125), abgehoben: isoVor(120), verbunden: isoVor(120) }]);
  const ende = await beendet(abgelaufen);

  assert.equal(ende.grund, "max-duration-cap", "der Anruf endet an seiner Hoechstdauer");
  assert.ok(umgebung.attrappe.offen().includes(calleeVon(haengend)), "Vorbedingung: Telnyx hat auf die erste Abfrage noch immer nicht geantwortet");
});

test("9229 Nachfrage: antwortet Telnyx auf keine Abfrage, hat Hermes bei 60 faelligen Anrufen auch nach vielen Takten nur 20 Abfragen gleichzeitig offen", GRENZE, async () => {
  const { attrappe } = umgebung;
  attrappe.antworteSonst(KEINE_ANTWORT);
  await legeAn(Array.from({ length: 60 }, (_leer, nr) => zeile({ id: `call_9229_haengt_${String(nr).padStart(2, "0")}`, abgehobenVor: 90 })));

  await spaetestens(() => attrappe.offen().length >= HOECHSTENS_GLEICHZEITIG);
  await spaetestens(() => attrappe.offen().length > HOECHSTENS_GLEICHZEITIG, VIELE_TAKTE_MS);
  assert.equal(attrappe.offen().length, HOECHSTENS_GLEICHZEITIG, "solange Telnyx haengt, kommen keine weiteren Abfragen dazu");
});

test("9011 Nachfrage K11: kommt call.hangup erst nach dem Ende durch die Nachfrage, bekommt Telnyx 200, und Status, Ergebnis, Ende und Minuten bleiben gleich", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: beendetUm(vor(40)) });
  const ende = await beendet(id);
  await umgebung.srv.hintergrund.abwarten();
  const sicht = await imApi(id);

  for (const leitung of [calleeVon(id), elVon(id)]) assert.equal((await sende(id, "call.hangup", leitung)).status, HTTP_OK);
  await umgebung.srv.hintergrund.abwarten();
  await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();

  assert.deepEqual(await anrufende(id), ende);
  const danach = await imApi(id);
  assert.deepEqual(
    [danach.status, danach.endedAt, danach.summary, danach.objectiveAchieved],
    [sicht.status, sicht.endedAt, sicht.summary, sicht.objectiveAchieved],
  );
});

async function anrufPerApi() {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: "+4915112393001", objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
  });
  assert.equal(antwort.status, HTTP_OK, "der Anruf startet");
  return (await antwort.json()).callId;
}

test("9011 Nachfrage K12: starb die Instanz nach der Wahl, bevor sie die Leitungskennung am Anruf speicherte, endet der abgehobene Anruf trotzdem mit der Endezeit von Telnyx", GRENZE, async () => {
  umgebung.attrappe.antworteSonst(LEBT);
  const id = await anrufPerApi();
  await umgebung.srv.sql("UPDATE call SET call_control_id = NULL WHERE id = $1", [id]);
  assert.equal((await anrufende(id)).leitung, null, "Vorbedingung: am Anruf fehlt die Leitungskennung");

  assert.equal((await sende(id, "call.answered")).status, HTTP_OK);
  await spaetestens(async () => (await anrufende(id)).elLeitung === elVon(id));
  assert.equal((await sende(id, "call.answered", elVon(id))).status, HTTP_OK);
  assert.equal((await sende(id, "call.playback.ended")).status, HTTP_OK);
  await spaetestens(async () => (await anrufende(id)).verbunden);
  assert.equal((await anrufende(id)).verbunden, true, "Vorbedingung: der Anruf ist mit ElevenLabs verbunden");
  await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();

  const endeUm = vor(-20);
  umgebung.attrappe.antworte(calleeVon(id), beendetUm(endeUm));
  await stelleVor(NACHFRAGE_ABSTAND_S);
  const ende = await beendet(id);

  assert.equal(ende.status, "completed");
  assert.equal(ende.ende, endeUm);
  assert.equal(ende.minuten, 1);
  await spaetestens(() => umgebung.attrappe.aufgelegt(elVon(id)) >= 1);
  assert.ok(umgebung.attrappe.aufgelegt(elVon(id)) >= 1, "die ElevenLabs-Leitung bekommt einen Auflegebefehl");
});

test("9011 Nachfrage: nennt Telnyx eine Endezeit in der Zukunft, endet der Anruf spaetestens jetzt", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: beendetUm(vor(-3_600)) });
  const ende = await beendet(id);
  assert.equal(ende.ende, vor(0));
  assert.equal(ende.minuten, 2, "gebucht wird nie ueber den Moment der Nachfrage hinaus");
});

test("9011 Nachfrage: nennt Telnyx eine Endezeit vor dem Abheben, endet der Anruf auf dem Abheben und kostet keine Minute", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: beendetUm(vor(600)) });
  const ende = await beendet(id);
  assert.equal(ende.ende, ende.abgehoben);
  assert.equal(ende.minuten, 0);
});

const hoechstdauerVorbeiOhneFaelligeFrist = (callId) => umgebung.srv.sql("UPDATE call SET max_duration_s = 60 WHERE id = $1", [callId]);

test("9428 Nachfrage: nennt Telnyx eine Endezeit nach der Hoechstdauer, endet und bucht der Anruf nur bis zur Hoechstdauer", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: KEINE_ANTWORT });
  await gefragt(id);
  await hoechstdauerVorbeiOhneFaelligeFrist(id);
  const nachDerHoechstdauer = beendetUm(vor(0));
  umgebung.attrappe.antworte(calleeVon(id), nachDerHoechstdauer);
  umgebung.attrappe.gibFrei(nachDerHoechstdauer);

  await beendet(id);
  await umgebung.srv.hintergrund.abwarten();
  const { status, ende, buchungen, minuten } = await anrufende(id);
  assert.deepEqual({ status, ende, buchungen, minuten }, { status: "completed", ende: vor(30), buchungen: 1, minuten: 1 }, "die Zeit nach der Hoechstdauer zahlt der Kunde nicht");
});

test("9011 Aufgelegt K8: bekommt Telnyx auf call.hangup 503, weil der Anruf nicht lesbar ist, und stellt nie erneut zu, beendet die Nachfrage den Anruf mit der Endezeit von Telnyx", GRENZE, async () => {
  const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: LEBT });
  await gefragt(id);
  await umgebung.srv.sql("ALTER TABLE anruf_schluessel RENAME TO anruf_schluessel_weg");
  try {
    assert.equal((await sende(id, "call.hangup")).status, HTTP_NICHT_ERREICHBAR);
  } finally {
    await umgebung.srv.sql("ALTER TABLE anruf_schluessel_weg RENAME TO anruf_schluessel");
  }
  await laeuftWeiter(id, "das Ende ist noch nicht gespeichert");

  const endeUm = vor(0);
  umgebung.attrappe.antworte(calleeVon(id), beendetUm(endeUm));
  await stelleVor(NACHFRAGE_ABSTAND_S);
  const ende = await beendet(id);
  assert.deepEqual([ende.status, ende.ende, ende.minuten, ende.buchungen], ["completed", endeUm, 2, 1]);
});

for (const beimZugriff of [1, 2])
  test(`9011 Nachfrage: kennt Telnyx die Leitung nicht mehr und scheitert danach das ${beimZugriff}. Lesen des Anrufs, endet er trotzdem auf der letzten Nachfrage, bei der die Leitung lebte`, GRENZE, async () => {
    const id = await verbundenerAnruf({ abgehobenVor: 90, antwort: LEBT });
    await gefragt(id);
    await laeuftWeiter(id, "die Leitung lebt");
    const lebteZuletzt = vor(0);
    umgebung.attrappe.antworte(calleeVon(id), KEINE_ANTWORT);
    await stelleVor(NACHFRAGE_ABSTAND_S);
    await gefragt(id, 2);

    const stoerung = await lesenDesAnrufsScheitertEinmal(umgebung.srv.sql, id, { beimZugriff });
    umgebung.attrappe.antworte(calleeVon(id), unbekannt(UNBEKANNT_CODE));
    umgebung.attrappe.gibFrei(unbekannt(UNBEKANNT_CODE));
    await spaetestens(stoerung.gescheitert);
    assert.ok(await stoerung.gescheitert(), "Vorbedingung: das Lesen ist gescheitert");
    await stoerung.beheben();
    await eineSpaetereNachfrageHatEinenAnderenAnrufBeendet();

    await stelleVor(NACHFRAGE_ABSTAND_S);
    const ende = await beendet(id);
    assert.equal(ende.ende, lebteZuletzt, "das Ende ist die letzte Nachfrage mit lebender Leitung, nicht der Moment des Auflegens");
    assert.equal(ende.minuten, 2);
  });
