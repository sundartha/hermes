import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, speichernDesEndes, stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import {
  EINGEHEND_SQL, ENDE_SQL, VERBUNDEN_SQL,
  calleeVon, elVon, gespraechVon, nachfrageUmgebung, sidVon, starteTelnyxUndElevenLabs,
} from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const RUHIGER_TAKT_MS = 600_000;
const ERGEBNIS_ABSTAND_MS = 100;
const HOECHSTENS_ZUGRIFFE = 15;
const ABGEHOBEN_VOR_S = 90;
const AUFGELEGT_VOR_S = 40;
const HOECHSTDAUER_S = 60;
const MS_JE_SEKUNDE = 1_000;
const BETREIBER = seedCall().tenantId;

const umgebung = {};
const elevenLabs = { haelt: null };

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs({
    gespraech: async (_stand, kennung) => {
      await elevenLabs.haelt?.promise;
      return { ...CONVERSATION_IN_PROGRESS, conversation_id: kennung };
    },
  });
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufPglite({
    env: {
      ...nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, kennung: "9011_endstatus", taktMs: RUHIGER_TAKT_MS }),
      ELEVENLABS_RESULT_POLL_MS: String(ERGEBNIS_ABSTAND_MS),
    },
    seed: seedState({ tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, START);

after(async () => {
  elevenLabs.haelt?.resolve();
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

let zaehler = 0;

async function laufenderAnruf({ verbunden, abgehoben = isoVor(ABGEHOBEN_VOR_S) }) {
  const id = `call_9011_s${(zaehler += 1)}`;
  const zeile = { id, tenant_id: BETREIBER, gespraech: verbunden ? gespraechVon(id) : null, nachlauf: null, begonnen: abgehoben, abgehoben, dauer: 36_000 };
  await umgebung.srv.sql(EINGEHEND_SQL, [JSON.stringify([zeile])]);
  return id;
}

async function stand(callId) {
  await umgebung.srv.hintergrund.abwarten();
  const { rows } = await umgebung.srv.sql(ENDE_SQL, [callId]);
  const { status, failure_reason: grund, ended_at: ende, buchungen, minuten } = rows[0];
  return { status, grund, ende: ende && new Date(ende).toISOString(), buchungen, minuten };
}

async function endeGespeichert(callId) {
  const { rows } = await umgebung.srv.sql("SELECT status <> 'active' AS gespeichert FROM call WHERE id = $1", [callId]);
  return rows[0].gespeichert;
}

async function sendeSigniert(pfad, inhaltsart, roh) {
  const zeit = String(nowSeconds() - 120 + (zaehler += 1));
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": inhaltsart, "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
  return antwort.status;
}

function meldeStatus(callId, felder = { CallStatus: "completed" }) {
  const roh = new URLSearchParams({ CallSid: sidVon(callId), ...felder }).toString();
  return sendeSigniert(`/voice/status?callId=${callId}`, "application/x-www-form-urlencoded", roh);
}

function meldeAufgelegt(callId, leitung, zeitangabe) {
  const daten = { id: `evt-9428-${(zaehler += 1)}`, event_type: "call.hangup", ...zeitangabe, payload: { call_control_id: leitung, hangup_cause: "normal_clearing" } };
  return sendeSigniert(`/voice/vorspann?callId=${callId}`, "application/json", JSON.stringify({ data: daten }));
}

const ENDSTATUS_WEGE = [
  { weg: "mit der Anruf-Id in der Adresse", pfad: (callId) => `/voice/status?callId=${callId}`, felder: () => ({ CallStatus: "completed" }) },
  { weg: "nur mit der Anbieterkennung", pfad: () => "/voice/status", felder: (callId) => ({ CallStatus: "completed", CallSid: sidVon(callId) }) },
];
const meldeEndstatus = ({ pfad, felder }, callId) => sendeSigniert(pfad(callId), "application/x-www-form-urlencoded", new URLSearchParams(felder(callId)).toString());

for (const { weg, ...meldung } of ENDSTATUS_WEGE) {
  test(`Meldet Telnyx das Ende eines Anrufs ${weg}, ist genau dieser Anruf danach beendet, auch wenn ihn eine andere Instanz angelegt hat`, GRENZE, async () => {
    const id = await laufenderAnruf({ verbunden: false });
    const anderer = await laufenderAnruf({ verbunden: false });
    await umgebung.srv.sql("DELETE FROM anruf_schluessel WHERE call_id = ANY($1)", [[id, anderer]]);
    assert.equal(await meldeEndstatus(meldung, id), HTTP_OK);
    assert.deepEqual([(await stand(id)).status, (await stand(anderer)).status], ["completed", "active"]);
  });

  test(`Meldet Telnyx das Ende eines unbekannten Anrufs ${weg}, bekommt es 200, und kein laufender Anruf endet`, GRENZE, async () => {
    const laufend = await laufenderAnruf({ verbunden: false });
    assert.equal(await meldeEndstatus(meldung, "call_9483_gibt_es_nicht"), HTTP_OK);
    assert.equal((await stand(laufend)).status, "active");
  });

  test(`Ist die Suche nach dem Anruf nicht lesbar, wenn Telnyx sein Ende ${weg} meldet, bekommt es 503, und die naechste Zustellung beendet den Anruf`, GRENZE, async (t) => {
    const id = await laufenderAnruf({ verbunden: false });
    const stoerung = await stoereDatenbank(t, umgebung.srv.sql, sucheUeberAlleKunden("call"));
    assert.equal(await meldeEndstatus(meldung, id), HTTP_NICHT_ERREICHBAR);
    await stoerung.beheben();
    assert.equal((await stand(id)).status, "active");
    assert.equal(await meldeEndstatus(meldung, id), HTTP_OK);
    assert.equal((await stand(id)).status, "completed");
  });
}

for (const status of ["completed", "failed"])
  test(`9011 Endstatus K1 (${status}): laesst sich das Ende eines nicht verbundenen eingehenden Anrufs nicht speichern, bekommt Telnyx 503; die naechste Zustellung bekommt 200, und der Anruf endet und bucht genau einmal`, GRENZE, async (t) => {
    const ohneStoerung = await laufenderAnruf({ verbunden: false });
    assert.equal(await meldeStatus(ohneStoerung, { CallStatus: status }), HTTP_OK);
    const vergleich = await stand(ohneStoerung);

    const id = await laufenderAnruf({ verbunden: false });
    const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(id));
    assert.equal(await meldeStatus(id, { CallStatus: status }), HTTP_NICHT_ERREICHBAR, "ohne gespeichertes Ende darf Telnyx die Meldung nicht fuer erledigt halten");
    assert.ok((await stoerung.treffer()) >= 1, "Vorbedingung: Hermes hat versucht, das Ende zu speichern");
    assert.equal((await stand(id)).status, "active");
    await stoerung.beheben();

    assert.equal(await meldeStatus(id, { CallStatus: status }), HTTP_OK);
    const ende = await stand(id);
    assert.deepEqual([ende.status, ende.grund, ende.buchungen], [vergleich.status, vergleich.grund, 1], "der Anruf endet wie ohne Stoerung");

    assert.equal(await meldeStatus(id, { CallStatus: status }), HTTP_OK, "eine weitere Zustellung zum beendeten Anruf wird bestaetigt");
    assert.deepEqual(await stand(id), ende, "sie aendert nichts mehr");
  });

test("9011 Endstatus K2: laesst sich das Ende eines verbundenen eingehenden Anrufs nicht speichern, bekommt Telnyx 503; die naechste Zustellung bekommt 200, und der Anruf endet und bucht genau einmal, ohne auf ElevenLabs zu warten", GRENZE, async (t) => {
  const id = await laufenderAnruf({ verbunden: true });
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(id));
  assert.equal(await meldeStatus(id), HTTP_NICHT_ERREICHBAR, "ohne gespeichertes Ende darf Telnyx die Meldung nicht fuer erledigt halten");
  assert.ok((await stoerung.treffer()) >= 1, "Vorbedingung: Hermes hat versucht, das Ende zu speichern");
  assert.equal(await endeGespeichert(id), false);
  await stoerung.beheben();

  assert.equal(await meldeStatus(id), HTTP_OK);
  assert.equal(await endeGespeichert(id), true, "mit der 200 ist das Ende gespeichert");
  const ende = await stand(id);
  assert.deepEqual([ende.status, ende.grund, ende.buchungen], ["completed", null, 1]);

  assert.equal(await meldeStatus(id), HTTP_OK);
  assert.deepEqual(await stand(id), ende, "eine weitere Zustellung aendert nichts mehr");
});

for (const [art, verbunden] of [["nicht verbundenen", false], ["verbundenen", true]])
  test(`9011 Endstatus K3: scheitert waehrend des Endstatus eines ${art} eingehenden Anrufs irgendein einzelnes Lesen des Anrufs, bekommt Telnyx nur dann 200, wenn das Ende gespeichert ist, sonst 503, und die naechste Zustellung holt es nach`, GRENZE, async (t) => {
    let getroffen = 0;
    for (let beimZugriff = 1; beimZugriff <= HOECHSTENS_ZUGRIFFE; beimZugriff += 1) {
      const id = await laufenderAnruf({ verbunden });
      const stoerung = await stoereDatenbank(t, umgebung.srv.sql, { ...lesenDesAnrufs(id), abMal: beimZugriff, hoechstens: 1 });
      const antwort = await meldeStatus(id);
      const gescheitert = (await stoerung.treffer()) > 0;
      const gespeichert = await endeGespeichert(id);
      await stoerung.zurueckziehen();

      if (gespeichert) assert.ok([HTTP_OK, HTTP_NICHT_ERREICHBAR].includes(antwort), `Lesen Nr. ${beimZugriff}: Antwort ${antwort}`);
      else assert.equal(antwort, HTTP_NICHT_ERREICHBAR, `Lesen Nr. ${beimZugriff} scheitert und das Ende ist nicht gespeichert: Telnyx muss erneut zustellen`);
      assert.equal(await meldeStatus(id), HTTP_OK, `Lesen Nr. ${beimZugriff}: die naechste Zustellung gelingt`);
      assert.equal(await endeGespeichert(id), true, `Lesen Nr. ${beimZugriff}: nach der naechsten Zustellung ist das Ende gespeichert`);
      if (!gescheitert) break;
      getroffen += 1;
    }
    assert.ok(getroffen >= 1, "Vorbedingung: mindestens ein Lesen ist waehrend der Zustellung gescheitert");
  });

const AUFLEGEWUNSCH_SQL = `INSERT INTO leitung_auflegen (leitung, weg, provider, call_id, tenant_id, faellig_um, lease_bis, versuche)
  VALUES ($1, 'texml', 'telnyx', $2, $3, now() + interval '1 hour', NULL, 0)`;

async function offeneAuflegewuensche(callId) {
  const { rows } = await umgebung.srv.sql("SELECT count(*)::int AS anzahl FROM leitung_auflegen WHERE leitung = $1", [sidVon(callId)]);
  return rows[0].anzahl;
}

test("9011 Endstatus: laesst sich nur der offene Auflegewunsch der Leitung nicht erledigen, endet der Anruf trotzdem sofort, Telnyx bekommt aber 503, und die naechste Zustellung erledigt den Wunsch, ohne am Ende etwas zu aendern", GRENZE, async (t) => {
  const id = await laufenderAnruf({ verbunden: false });
  await umgebung.srv.sql(AUFLEGEWUNSCH_SQL, [sidVon(id), id, BETREIBER]);
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, { tabelle: "leitung_auflegen", bei: "DELETE", wenn: `OLD.leitung = '${sidVon(id)}'` });
  assert.equal(await meldeStatus(id), HTTP_NICHT_ERREICHBAR, "sonst legte Hermes eine Leitung weiter auf, die es nicht mehr gibt");
  assert.ok((await stoerung.treffer()) >= 1, "Vorbedingung: Hermes hat versucht, den Auflegewunsch zu erledigen");
  const ende = await stand(id);
  assert.deepEqual([ende.status, ende.buchungen], ["completed", 1], "das Ende haengt nicht am Auflegewunsch");
  await stoerung.beheben();

  assert.equal(await meldeStatus(id), HTTP_OK);
  assert.equal(await offeneAuflegewuensche(id), 0);
  assert.deepEqual(await stand(id), ende);
});

for (const [fall, felder] of [
  ["in-progress", { CallStatus: "in-progress" }],
  ["ringing", { CallStatus: "ringing" }],
  ["eine Sprechmeldung", { event_type: "call.speak.ended", status: "completed" }],
])
  test(`9011 Endstatus K4: ${fall} an /voice/status bekommt 200, auch wenn der Anruf gerade nicht lesbar ist, und der Anruf laeuft weiter`, GRENZE, async (t) => {
    for (const verbunden of [false, true]) {
      const id = await laufenderAnruf({ verbunden });
      assert.equal(await meldeStatus(id, felder), HTTP_OK);
      const stoerung = await stoereDatenbank(t, umgebung.srv.sql, { ...lesenDesAnrufs(id), hoechstens: 1 });
      assert.equal(await meldeStatus(id, felder), HTTP_OK);
      await umgebung.srv.warteBis({ signal: AbortSignal.timeout(GRENZE.timeout) }, async () => (await stoerung.treffer()) > 0);
      await stoerung.beheben();
      assert.equal((await stand(id)).status, "active");
      assert.equal(await endeGespeichert(id), false);
    }
  });

test("9011 Endstatus K4: ein Endstatus zu einem unbekannten Anruf bekommt 200, sonst stellte Telnyx ihn vergeblich erneut zu", GRENZE, async () => {
  assert.equal(await meldeStatus("call_9011_gibt_es_nicht"), HTTP_OK);
});

test("9011 Endstatus K5: haelt ElevenLabs die Antwort auf die Ergebnisabfrage zurueck, bekommt Telnyx trotzdem 200, und das Ende ist dann schon gespeichert und gebucht", GRENZE, async () => {
  const id = await laufenderAnruf({ verbunden: true });
  elevenLabs.haelt = Promise.withResolvers();
  try {
    assert.equal(await meldeStatus(id), HTTP_OK);
    assert.equal(await endeGespeichert(id), true);
    const { status, buchungen } = await stand(id);
    assert.deepEqual({ status, buchungen }, { status: "completed", buchungen: 1 });
  } finally {
    elevenLabs.haelt.resolve();
    elevenLabs.haelt = null;
  }
});

const SCHREIBWEISEN = [
  ["2026-01-15T10:30:00.123Z", (iso) => iso],
  ["2026-01-15 10:30:00.123456Z", (iso) => iso.replace("T", " ").replace("Z", "456Z")],
  ["Thu, 15 Jan 2026 10:30:00 +0000", (iso) => new Date(iso).toUTCString().replace("GMT", "+0000")],
];

const aufgelegtUm = () => isoVor(AUFGELEGT_VOR_S).replace(/\.\d+Z$/, ".000Z");

for (const [schreibweise, schreibe] of SCHREIBWEISEN)
  test(`9011 Endstatus: gelingt das Speichern erst mit einer spaeteren Zustellung, endet der Anruf mit dem Timestamp der Meldung (Schreibweise ${schreibweise}), und die Zeit bis zur erneuten Zustellung zahlt der Kunde nicht`, GRENZE, async (t) => {
    const id = await laufenderAnruf({ verbunden: false });
    const endeUm = aufgelegtUm();
    const meldung = { CallStatus: "completed", Timestamp: schreibe(endeUm) };
    const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(id));
    assert.equal(await meldeStatus(id, meldung), HTTP_NICHT_ERREICHBAR);
    await stoerung.beheben();

    assert.equal(await meldeStatus(id, meldung), HTTP_OK);
    const ende = await stand(id);
    assert.deepEqual([ende.status, ende.ende, ende.minuten], ["completed", endeUm, 1], "50 s bis zum Auflegen sind eine Minute");
  });

test("9011 Endstatus: gelingt das Speichern bei einem verbundenen Anruf erst mit einer spaeteren Zustellung, endet er mit dem Timestamp der Meldung", GRENZE, async (t) => {
  const id = await laufenderAnruf({ verbunden: true });
  const endeUm = aufgelegtUm();
  const meldung = { CallStatus: "completed", Timestamp: endeUm };
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(id));
  assert.equal(await meldeStatus(id, meldung), HTTP_NICHT_ERREICHBAR);
  await stoerung.beheben();

  assert.equal(await meldeStatus(id, meldung), HTTP_OK);
  const ende = await stand(id);
  assert.deepEqual([ende.status, ende.ende, ende.minuten], ["completed", endeUm, 1]);
});

for (const [fall, Timestamp] of [["in der Zukunft", () => isoVor(-3_600)], ["der unlesbar ist", () => "gestern"]])
  test(`9011 Endstatus: ein Timestamp ${fall} verschiebt das Ende nicht, der Anruf endet mit dem Eintreffen der Meldung`, GRENZE, async () => {
    const id = await laufenderAnruf({ verbunden: false });
    const vorher = isoVor(0);
    assert.equal(await meldeStatus(id, { CallStatus: "completed", Timestamp: Timestamp() }), HTTP_OK);
    const { ende } = await stand(id);
    assert.ok(ende >= vorher && ende <= isoVor(0), `ended_at ${ende}, gemeldet ab ${vorher}`);
  });

const HOECHSTDAUER_FRIST = "FROM anruf_frist WHERE call_id = $1 AND art = 'hoechstdauer'";

async function hoechstdauerFristSteht(callId) {
  const { rows } = await umgebung.srv.sql(`SELECT 1 ${HOECHSTDAUER_FRIST}`, [callId]);
  return rows.length > 0;
}

async function ueberwachtSobaldFristNeuAngelegt(callId) {
  await umgebung.srv.sql(`DELETE ${HOECHSTDAUER_FRIST}`, [callId]);
  assert.equal(await meldeStatus(callId, { CallStatus: "in-progress" }), HTTP_OK);
  await umgebung.srv.warteBis({ signal: AbortSignal.timeout(GRENZE.timeout) }, () => hoechstdauerFristSteht(callId));
}

const hoechstdauerVorbeiOhneFaelligeFrist = (callId) => umgebung.srv.sql("UPDATE call SET max_duration_s = $2 WHERE id = $1", [callId, HOECHSTDAUER_S]);

async function endetAnDerHoechstdauer(callId, abgehoben) {
  const { status, ende, buchungen, minuten } = await stand(callId);
  assert.deepEqual(
    { status, ende, buchungen, minuten },
    { status: "completed", ende: new Date(Date.parse(abgehoben) + HOECHSTDAUER_S * MS_JE_SEKUNDE).toISOString(), buchungen: 1, minuten: 1 },
    "die Zeit nach der Hoechstdauer zahlt der Kunde nicht",
  );
}

for (const [fall, zeitangabe] of [
  ["mit aktuellem Timestamp", () => ({ Timestamp: isoVor(0) })],
  ["ohne Timestamp", () => ({})],
  ["mit unlesbarem Timestamp", () => ({ Timestamp: "gestern" })],
])
  test(`9428 Endstatus: meldet Telnyx das Ende eines eingehenden Anrufs erst nach der Hoechstdauer, ${fall}, endet und bucht er nur bis zur Hoechstdauer`, GRENZE, async () => {
    const abgehoben = isoVor(ABGEHOBEN_VOR_S);
    const id = await laufenderAnruf({ verbunden: false, abgehoben });
    await ueberwachtSobaldFristNeuAngelegt(id);
    await hoechstdauerVorbeiOhneFaelligeFrist(id);

    assert.equal(await meldeStatus(id, { CallStatus: "completed", ...zeitangabe() }), HTTP_OK);
    await endetAnDerHoechstdauer(id, abgehoben);
  });

for (const [bein, leitungVon] of [["des Angerufenen", calleeVon], ["von ElevenLabs", elVon]])
  for (const [fall, zeitangabe] of [["mit occurred_at", () => ({ occurred_at: isoVor(0) })], ["ohne occurred_at", () => ({})]])
    test(`9428 Aufgelegt: meldet Telnyx call.hangup fuer die Leitung ${bein} eines verbundenen ausgehenden Anrufs erst nach der Hoechstdauer, ${fall}, endet und bucht er nur bis zur Hoechstdauer`, GRENZE, async () => {
      const id = `call_9428_v${(zaehler += 1)}`;
      const abgehoben = isoVor(ABGEHOBEN_VOR_S);
      await umgebung.srv.sql(VERBUNDEN_SQL, [JSON.stringify([{ id, tenant_id: BETREIBER, begonnen: abgehoben, abgehoben, verbunden: abgehoben, dauer: 36_000 }])]);
      await hoechstdauerVorbeiOhneFaelligeFrist(id);

      assert.equal(await meldeAufgelegt(id, leitungVon(id), zeitangabe()), HTTP_OK);
      await endetAnDerHoechstdauer(id, abgehoben);
    });
