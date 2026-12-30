import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { OWNER_TEST_FIRST_NAME, OWNER_TEST_NUMBER, nowSeconds, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn, speichernDesEndes } from "../gemeinsam/datenbank-stoerung.js";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { calleeVon, elVon, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const SEKUNDEN_JE_MINUTE = 60;
const TAKT_DES_FRISTENLAUFS_S = 15;
const FRISTENLAUF_TAKT_MS = 100;
const AUFLEGEN_SPAETESTENS_MS = 15_000;
const ELEVENLABS_HOECHSTDAUER_S = 7200;

const kunde = (index) => ({
  id: `t_hoechstdauer_7975_${index}`,
  sub: `sub-hoechstdauer-7975-${index}`,
  nummer: `+491511000797${index}`,
  ziel: neueAnrufNummer(index),
});
const KUNDE_KLINGELN = kunde(1);
const KUNDE_BUCHUNG = kunde(2);
const KUNDE_KAPPUNG = kunde(3);
const KUNDE_RUECKHALT = kunde(4);
const KUNDE_AUFGEBRAUCHT = kunde(5);
const KUNDE_EINGEHEND = kunde(6);
const KUNDEN = [KUNDE_KLINGELN, KUNDE_BUCHUNG, KUNDE_KAPPUNG, KUNDE_RUECKHALT, KUNDE_AUFGEBRAUCHT, KUNDE_EINGEHEND];
const ZIEL_DES_BETREIBERS = neueAnrufNummer(KUNDEN.length + 1);
const KONTINGENT_STARTER = 30;
const GEBUCHT_FUER_DREI_RESTMINUTEN = 27;
const DREI_RESTMINUTEN = 3;
const KLINGELZEIT_S = 40;
const GESPRAECH_61_S = 61;
const KLINGELN_60_S = 60;
const ZWEI_ANGEFANGENE_MINUTEN = 2;
const LAUFEND_SEIT_DREI_MINUTEN_S = 121;
const ANRUFER = "+4915199997975";

const PERIODENBEGINN_2026_01_01_SEKUNDEN = Date.UTC(2026, 0, 1) / MS_JE_SEKUNDE;
const GEBUCHT_AM_2026_06_01 = "2026-06-01T00:00:00.000Z";

const gebuchteMinuten = (tenantId, menge) => ({
  id: `ue_${tenantId}_vorab`,
  tenantId,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity: menge,
  costCents: 0,
  occurredAt: GEBUCHT_AM_2026_06_01,
  stripeMeterSent: false,
});

function saat() {
  const stand = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME },
      ...KUNDEN.map(({ id, sub }) => ({
        id,
        status: "active",
        idpSubject: sub,
        ownerName: "Kunde Hoechstdauer",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN,
      })),
    ],
    numbers: [
      ...KUNDEN.map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
      vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: OWNER_TEST_NUMBER.e164, id: "num_owner_7975" }),
    ],
    profiles: Object.fromEntries(KUNDEN.map(({ id }) => [id, { maxCallsPerHour: null }])),
  });
  stand.usageEvents = KUNDEN.map(({ id }) => gebuchteMinuten(id, GEBUCHT_FUER_DREI_RESTMINUTEN));
  return stand;
}

const umgebung = {};

let vorgestelltMs = 0;
async function zeitVergeht(ms) {
  await uhrVorstellen(umgebung.srv, ms);
  vorgestelltMs += ms;
}
const hermesZeitS = () => String(nowSeconds() + vorgestelltMs / MS_JE_SEKUNDE);

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "7975-h3" }),
    ...vorspannMandantenUmgebung([...KUNDEN.map(({ id }) => id), BOOTSTRAP_TENANT_ID]),
    MULTI_TENANT: "true",
    MINUTEN_STARTER: String(KONTINGENT_STARTER),
    FRISTEN_TAKT_MS: String(FRISTENLAUF_TAKT_MS),
  };
  umgebung.srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({ env, seed: saat() });
  await umgebung.srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", [KUNDEN.map(({ id }) => id)]);
  await uhrAnhalten(umgebung.srv);
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
}, GRENZE);

const ANRUFZEILE_SQL = `SELECT c.status, c.answered_at, c.max_duration_s, f.faellig_um AS hoechstdauer_um
  FROM call c LEFT JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer' WHERE c.id = $1`;

async function anrufzeile(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(ANRUFZEILE_SQL, [callId]);
  return zeile;
}

async function waehlzeit(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql("SELECT started_at FROM call WHERE id = $1", [callId]);
  return zeile.started_at;
}

const fristGeschrieben = (t, callId) =>
  umgebung.srv.warteBis(t, async () => {
    const zeile = await anrufzeile(callId);
    return zeile?.hoechstdauer_um ? zeile : null;
  });

const angenommen = (t, callId) =>
  umgebung.srv.warteBis(t, async () => {
    const zeile = await anrufzeile(callId);
    return zeile?.answered_at ? zeile : null;
  });

const abgehobenUnd = (t, callId) =>
  umgebung.srv.warteBis(t, async () => {
    const zeile = await anrufzeile(callId);
    assert.equal(zeile?.status, "active", "nach dem Abheben laeuft das Gespraech, Hermes legt nicht auf");
    return zeile.answered_at && zeile.max_duration_s && zeile.hoechstdauer_um ? zeile : null;
  });

const agentAngewaehlt = (t, callId) =>
  umgebung.srv.warteBis(t, async () => {
    const {
      rows: [zeile],
    } = await umgebung.srv.sql("SELECT el_call_control_id FROM call WHERE id = $1", [callId]);
    return zeile.el_call_control_id;
  });

function pruefeFristAbAbheben(zeile, dauerS) {
  const abgehobenMs = Date.parse(new Date(zeile.answered_at).toISOString());
  const fristMs = Date.parse(new Date(zeile.hoechstdauer_um).toISOString());
  const abstandS = (fristMs - abgehobenMs) / MS_JE_SEKUNDE;
  assert.ok(
    abstandS >= dauerS && abstandS <= dauerS + TAKT_DES_FRISTENLAUFS_S,
    `die Hoechstdauer-Frist liegt ${dauerS} s bis ${dauerS + TAKT_DES_FRISTENLAUFS_S} s nach dem Abheben, ist aber ${abstandS} s danach`,
  );
}

function sendeSigniert(pfad, typ, koerper) {
  const zeit = hermesZeitS();
  return abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": typ, "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, koerper) },
    body: koerper,
  });
}

const sendeFormular = (pfad, felder) => sendeSigniert(pfad, "application/x-www-form-urlencoded", new URLSearchParams(felder).toString());

let ereignisZaehler = 0;
async function telnyxEreignis(callId, typ, { bein = calleeVon(callId), ...angaben } = {}) {
  const roh = JSON.stringify({ data: { id: `evt-7975-h3-${(ereignisZaehler += 1)}`, event_type: typ, payload: { call_control_id: bein, ...angaben } } });
  const antwort = await sendeSigniert(`/voice/vorspann?callId=${callId}`, "application/json", roh);
  assert.equal(antwort.status, HTTP_OK, `Hermes nimmt ${typ} an`);
}

const aktionenAn = (bein, aktion) => umgebung.attrappe.pfade.filter((pfad) => pfad === `/v2/calls/${bein}/actions/${aktion}`);
const aktionenAm = (callId, aktion) => aktionenAn(calleeVon(callId), aktion);

const leitungFrei = (t, callId) =>
  umgebung.srv.warteBis(t, async () => {
    const { rows } = await umgebung.srv.sql("SELECT 1 FROM leitungsplatz WHERE call_id = $1", [callId]);
    return rows.length === 0;
  });

async function beideLeitungenAuflegen(t, callId) {
  await umgebung.srv.hintergrund.abwarten();
  await telnyxEreignis(callId, "call.hangup");
  if (umgebung.attrappe.waehlbefehle.includes(`vorspann-${callId}-el`)) {
    await umgebung.srv.warteBis(t, () => aktionenAn(elVon(callId), "hangup").length > 0);
    await telnyxEreignis(callId, "call.hangup", { bein: elVon(callId) });
  }
  await leitungFrei(t, callId);
}

async function ruftAus(t, to, { kopf = {}, ...angaben } = {}) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", ...kopf },
    body: JSON.stringify({
      to,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
      ...angaben,
    }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Anruf wird gewaehlt: ${text}`);
  const { callId } = JSON.parse(text);
  t.after(() => beideLeitungenAuflegen(t, callId));
  return callId;
}

const kundeRuftAus = (t, { sub, ziel }) => ruftAus(t, ziel, { kopf: { "X-Internal-Identity": sub }, language: "de" });
const betreiberRuftAus = (t) => ruftAus(t, ZIEL_DES_BETREIBERS);

async function angerufenerHebtAb(t, callId) {
  await telnyxEreignis(callId, "call.answered");
  const zeile = await abgehobenUnd(t, callId);
  await agentAngewaehlt(t, callId);
  return zeile;
}

async function gespraechBeginnt(t, callId) {
  const zeile = await angerufenerHebtAb(t, callId);
  await telnyxEreignis(callId, "call.playback.ended", { status: "completed" });
  await telnyxEreignis(callId, "call.answered", { bein: elVon(callId) });
  await umgebung.srv.warteBis(t, async () => {
    const { rows } = await umgebung.srv.sql("SELECT bridged_at FROM call WHERE id = $1", [callId]);
    return rows[0].bridged_at;
  });
  return zeile;
}

async function eingehenderAnruf(t, to) {
  const CallSid = `CA-7975-${to.slice(-4)}`;
  const antwort = await sendeFormular("/voice/incoming", { CallSid, From: ANRUFER, To: to });
  assert.equal(antwort.status, HTTP_OK);
  const texml = await antwort.text();
  assert.match(texml, /<Dial\b/, `Vorbedingung: der Anruf wird angenommen: ${texml}`);
  const { rows } = await umgebung.srv.sql("SELECT id FROM call WHERE direction = 'inbound' AND to_e164 = $1", [to]);
  assert.equal(rows.length, 1, "Vorbedingung: genau ein eingehender Anruf angelegt");
  const [{ id: callId }] = rows;
  t.after(async () => {
    assert.equal((await sendeFormular(`/voice/status?callId=${callId}`, { CallSid, CallStatus: "completed" })).status, HTTP_OK);
    await leitungFrei(t, callId);
  });
  return callId;
}

const abstandMs = (spaeter, frueher) => Date.parse(new Date(spaeter).toISOString()) - Date.parse(new Date(frueher).toISOString());

const BUCHUNG_SQL = "SELECT quantity, occurred_at FROM usage_event WHERE call_id = $1 AND kind = $2";

async function buchungenVon(callId) {
  const { rows } = await umgebung.srv.sql(BUCHUNG_SQL, [callId, USAGE_EVENT_KIND.VOICE_MINUTE]);
  return rows;
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, $5)`;

async function anrufLaeuftInAnderemProzess(t, { tenantId, abgehobenUm }) {
  const id = "call_laufend_7975_h3";
  await umgebung.srv.sql(LAUFENDER_ANRUF_SQL, [id, tenantId, "token-laufend-7975-h3", abgehobenUm, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE]);
  t.after(() => umgebung.srv.sql("UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1", [id, abgehobenUm]));
}

test("Ausgehend, 3 Restminuten: 40 s Klingeln, erst call.answered setzt maxDurationS = 180 und die Frist ab dem Abheben", GRENZE, async (t) => {
  const callId = await kundeRuftAus(t, KUNDE_KLINGELN);
  const gewaehltUm = await waehlzeit(callId);
  await zeitVergeht(KLINGELZEIT_S * MS_JE_SEKUNDE);
  const zeile = await angerufenerHebtAb(t, callId);

  assert.equal(abstandMs(zeile.answered_at, gewaehltUm), KLINGELZEIT_S * MS_JE_SEKUNDE, "answeredAt ist der Zeitpunkt von call.answered nach Hermes' Uhr, 40 s nach dem Waehlen");
  assert.equal(zeile.max_duration_s, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE, "maxDurationS = 3 Restminuten x 60 s beim Abheben");
  pruefeFristAbAbheben(zeile, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
});

test("Ausgehend: Waehlen bei t0, call.answered bei t0+60 s, Auflegen bei t0+121 s bucht genau einmal 2 Minuten ab dem Abheben, nicht 3", GRENZE, async (t) => {
  const callId = await kundeRuftAus(t, KUNDE_BUCHUNG);
  await zeitVergeht(KLINGELN_60_S * MS_JE_SEKUNDE);
  const zeile = await gespraechBeginnt(t, callId);
  pruefeFristAbAbheben(zeile, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
  await zeitVergeht(GESPRAECH_61_S * MS_JE_SEKUNDE);
  await telnyxEreignis(callId, "call.hangup");
  const [buchung, ...weitere] = await umgebung.srv.warteBis(t, async () => {
    const buchungen = await buchungenVon(callId);
    return buchungen.length > 0 ? buchungen : null;
  });

  assert.equal(weitere.length, 0, "der Anruf wird genau einmal gebucht");
  assert.equal(Number(buchung.quantity), ZWEI_ANGEFANGENE_MINUTEN, "61 s ab call.answered sind 2 angefangene Minuten, die Klingelzeit zaehlt nicht");
  assert.equal(abstandMs(buchung.occurred_at, zeile.answered_at), 0, "die Buchung traegt den Zeitpunkt des Abhebens");
});

const FRIST_JETZT_FAELLIG_SQL = "UPDATE anruf_frist SET faellig_um = now() - interval '1 second' WHERE call_id = $1 AND art = 'hoechstdauer'";
const GEBUCHT_SQL = "SELECT coalesce(sum(quantity), 0)::int AS minuten FROM usage_event WHERE tenant_id = $1 AND kind = $2";
const KAPPUNGSGRUND = "max-duration-cap";

async function gebuchteMinutenVon({ id }) {
  const {
    rows: [{ minuten }],
  } = await umgebung.srv.sql(GEBUCHT_SQL, [id, USAGE_EVENT_KIND.VOICE_MINUTE]);
  return minuten;
}

test("Ausgehend, 3 Restminuten: nach 180 s ab dem Abheben beendet Hermes den Anruf mit dem Kappungsgrund, bucht 3 Minuten, danach sind die Restminuten 0", GRENZE, async (t) => {
  const callId = await kundeRuftAus(t, KUNDE_KAPPUNG);
  await zeitVergeht(KLINGELZEIT_S * MS_JE_SEKUNDE);
  pruefeFristAbAbheben(await gespraechBeginnt(t, callId), DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
  await zeitVergeht((DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE + 1) * MS_JE_SEKUNDE);
  await umgebung.srv.sql(FRIST_JETZT_FAELLIG_SQL, [callId]);
  const ende = await umgebung.srv.warteBis(t, async () => {
    const buchungen = await buchungenVon(callId);
    return buchungen.length > 0 ? buchungen : null;
  });

  const zeile = await umgebung.srv.sql("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
  assert.equal(zeile.rows[0].failure_reason, KAPPUNGSGRUND, "Hermes beendet den Anruf an der Hoechstdauer der Restminuten");
  assert.equal(ende.length, 1, "der Anruf wird genau einmal gebucht");
  assert.equal(Number(ende[0].quantity), DREI_RESTMINUTEN, "gebucht werden die 3 Restminuten ab dem Abheben");
  assert.equal(await gebuchteMinutenVon(KUNDE_KAPPUNG), KONTINGENT_STARTER, "danach sind die Restminuten 0");
});

test("Ausgehend: beim Waehlen bekommt Telnyx time_limit_secs = 7200 als Rueckhalt, falls der Fristenlauf ausfaellt", GRENZE, async (t) => {
  const callId = await kundeRuftAus(t, KUNDE_RUECKHALT);
  const wahl = umgebung.attrappe.waehlaufrufe.find((aufruf) => aufruf.command_id === `vorspann-${callId}`);
  assert.ok(wahl, "Vorbedingung: Hermes waehlt den Angerufenen ueber Telnyx");
  assert.equal(wahl.time_limit_secs, ELEVENLABS_HOECHSTDAUER_S, "die Wahl traegt den ElevenLabs-Hoechstwert als Zeitgrenze beim Anbieter, nicht keine");
});

const auflegebefehleBinnenFrist = (callId) =>
  umgebung.srv
    .warteBis({ signal: AbortSignal.timeout(AUFLEGEN_SPAETESTENS_MS) }, () => aktionenAm(callId, "hangup").length, [umgebung.attrappe.ereignisse])
    .catch(() => aktionenAm(callId, "hangup").length);

test("Ausgehend, beim Abheben 0 Restminuten: Hermes legt den Angerufenen auch dann auf, wenn die Datenbank das Ende speichert, aber nicht mehr antwortet", GRENZE, async (t) => {
  const callId = await kundeRuftAus(t, KUNDE_AUFGEBRAUCHT);
  const abgehobenUm = new Date(Date.parse(await waehlzeit(callId)) - LAUFEND_SEIT_DREI_MINUTEN_S * MS_JE_SEKUNDE).toISOString();
  await anrufLaeuftInAnderemProzess(t, { tenantId: KUNDE_AUFGEBRAUCHT.id, abgehobenUm });
  const endeSpeichern = await halteDatenbankAn(t, umgebung.srv, speichernDesEndes(callId));

  await telnyxEreignis(callId, "call.answered");
  await endeSpeichern.erreicht(t);
  const auflegebefehle = await auflegebefehleBinnenFrist(callId);
  await endeSpeichern.beheben();

  assert.equal(auflegebefehle, 1, "Auflegebefehle an den Angerufenen, während die Antwort der Datenbank aussteht");
});

test("Ausgehend, Betreiber: call.answered setzt maxDurationS = 7200 und die Frist 7200 s ab dem Abheben", GRENZE, async (t) => {
  const callId = await betreiberRuftAus(t);
  await zeitVergeht(KLINGELZEIT_S * MS_JE_SEKUNDE);
  const zeile = await angerufenerHebtAb(t, callId);

  assert.equal(zeile.max_duration_s, ELEVENLABS_HOECHSTDAUER_S, "der Betreiber bekommt beim Abheben den ElevenLabs-Hoechstwert 7200 s");
  pruefeFristAbAbheben(zeile, ELEVENLABS_HOECHSTDAUER_S);
});

test("Eingehend, 3 Restminuten: Hermes nimmt an, maxDurationS = 180 und die Frist 180 s ab der Annahme", GRENZE, async (t) => {
  const callId = await eingehenderAnruf(t, KUNDE_EINGEHEND.nummer);
  const zeile = await angenommen(t, callId);

  assert.ok(zeile.answered_at, "Vorbedingung: Hermes hat den Anruf angenommen");
  assert.equal(zeile.max_duration_s, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE, "maxDurationS = 3 Restminuten x 60 s bei der Annahme");
  pruefeFristAbAbheben(await fristGeschrieben(t, callId), DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
});

test("Eingehend, Betreiber: keine Minutenpruefung, maxDurationS = 7200 und die Frist 7200 s ab der Annahme", GRENZE, async (t) => {
  const callId = await eingehenderAnruf(t, OWNER_TEST_NUMBER.e164);
  const zeile = await angenommen(t, callId);

  assert.equal(zeile.max_duration_s, ELEVENLABS_HOECHSTDAUER_S, "der Betreiber bekommt bei der Annahme den ElevenLabs-Hoechstwert 7200 s");
  pruefeFristAbAbheben(await fristGeschrieben(t, callId), ELEVENLABS_HOECHSTDAUER_S);
});
