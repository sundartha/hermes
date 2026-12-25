import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { OWNER_TEST_FIRST_NAME, OWNER_TEST_NUMBER, nowSeconds, seedState } from "../helpers.js";
import { starteHermesAufPgliteMitNutzungsereignissen } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { calleeVon, hebeAb, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const SEKUNDEN_JE_MINUTE = 60;
const TAKT_DES_FRISTENLAUFS_S = 15;
const ELEVENLABS_HOECHSTDAUER_S = 7200;

const KUNDE = "t_hoechstdauer_7975";
const KUNDE_SUB = "sub-hoechstdauer-7975";
const KUNDENNUMMER = "+4915110007975";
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

const gebuchteMinuten = (menge) => ({
  id: `ue_${KUNDE}_vorab`,
  tenantId: KUNDE,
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
      {
        id: KUNDE,
        status: "active",
        idpSubject: KUNDE_SUB,
        ownerName: "Kunde Hoechstdauer",
        kycLevel: "card",
        stripePlanSlug: "starter",
        stripeCurrentPeriodStart: PERIODENBEGINN_2026_01_01_SEKUNDEN,
      },
    ],
    numbers: [
      vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDENNUMMER, id: "num_kunde_7975" }),
      vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: OWNER_TEST_NUMBER.e164, id: "num_owner_7975" }),
    ],
    profiles: { [KUNDE]: { maxCallsPerHour: null } },
  });
  stand.usageEvents = [gebuchteMinuten(GEBUCHT_FUER_DREI_RESTMINUTEN)];
  return stand;
}

const umgebung = {};

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "7975-h3" }),
    ...vorspannMandantenUmgebung([KUNDE, BOOTSTRAP_TENANT_ID]),
    MULTI_TENANT: "true",
    MINUTEN_STARTER: String(KONTINGENT_STARTER),
  };
  umgebung.srv = await starteHermesAufPgliteMitNutzungsereignissen({ env, seed: saat() });
  await umgebung.srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = $1", [KUNDE, "aktiv"]);
}, GRENZE);

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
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
    return zeile?.answered_at && zeile.max_duration_s && zeile.hoechstdauer_um ? zeile : null;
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

async function kundeRuftAus() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Internal-Identity": KUNDE_SUB },
    body: JSON.stringify({
      to: neueAnrufNummer(1),
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
      language: "de",
    }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Kunde mit 3 Restminuten darf waehlen: ${text}`);
  return JSON.parse(text).callId;
}

async function betreiberRuftAus() {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: neueAnrufNummer(2),
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Vorbedingung: der Betreiber darf waehlen: ${text}`);
  return JSON.parse(text).callId;
}

function ruftAn(to) {
  const body = new URLSearchParams({ CallSid: `CA-7975-${to.slice(-4)}`, From: ANRUFER, To: to }).toString();
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/incoming`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, body) },
    body,
  });
}

async function eingehenderAnruf(to) {
  const antwort = await ruftAn(to);
  assert.equal(antwort.status, HTTP_OK);
  const texml = await antwort.text();
  assert.match(texml, /<Dial\b/, `Vorbedingung: der Anruf wird angenommen: ${texml}`);
  const { rows } = await umgebung.srv.sql("SELECT id FROM call WHERE direction = 'inbound' AND to_e164 = $1", [to]);
  assert.equal(rows.length, 1, "Vorbedingung: genau ein eingehender Anruf angelegt");
  return rows[0].id;
}

let ereignisZaehler = 0;
function telnyxEreignis(callId, typ) {
  const roh = JSON.stringify({ data: { id: `evt-7975-h3-${(ereignisZaehler += 1)}`, event_type: typ, payload: { call_control_id: calleeVon(callId) } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

const abstandMs = (spaeter, frueher) => Date.parse(new Date(spaeter).toISOString()) - Date.parse(new Date(frueher).toISOString());

const aktionenAm = (callId, aktion) => umgebung.attrappe.pfade.filter((pfad) => pfad === `/v2/calls/${calleeVon(callId)}/actions/${aktion}`);

const BUCHUNG_SQL = "SELECT quantity, occurred_at FROM usage_event WHERE call_id = $1 AND kind = $2";

async function buchungenVon(callId) {
  const { rows } = await umgebung.srv.sql(BUCHUNG_SQL, [callId, USAGE_EVENT_KIND.VOICE_MINUTE]);
  return rows;
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', now() - make_interval(secs => $4), now() - make_interval(secs => $4), $5)`;

const anrufLaeuftInAnderemProzess = (seitSekunden) =>
  umgebung.srv.sql(LAUFENDER_ANRUF_SQL, ["call_laufend_7975_h3", KUNDE, "token-laufend-7975-h3", seitSekunden, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE]);

test("Ausgehend, 3 Restminuten: 40 s Klingeln, erst call.answered setzt maxDurationS = 180 und die Frist ab dem Abheben", GRENZE, async (t) => {
  await uhrAnhalten(umgebung.srv);
  const callId = await kundeRuftAus();
  const gewaehltUm = await waehlzeit(callId);
  await uhrVorstellen(umgebung.srv, KLINGELZEIT_S * MS_JE_SEKUNDE);
  assert.equal((await hebeAb(umgebung.srv, umgebung.signer, callId)).status, HTTP_OK);
  const zeile = await abgehobenUnd(t, callId);

  assert.equal(abstandMs(zeile.answered_at, gewaehltUm), KLINGELZEIT_S * MS_JE_SEKUNDE, "answeredAt ist der Zeitpunkt von call.answered nach Hermes' Uhr, 40 s nach dem Waehlen");
  assert.equal(zeile.max_duration_s, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE, "maxDurationS = 3 Restminuten x 60 s beim Abheben");
  pruefeFristAbAbheben(zeile, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
});

test("Ausgehend: Waehlen bei t0, call.answered bei t0+60 s, Auflegen bei t0+121 s bucht genau einmal 2 Minuten ab dem Abheben, nicht 3", GRENZE, async (t) => {
  await uhrAnhalten(umgebung.srv);
  const callId = await kundeRuftAus();
  await uhrVorstellen(umgebung.srv, KLINGELN_60_S * MS_JE_SEKUNDE);
  assert.equal((await hebeAb(umgebung.srv, umgebung.signer, callId)).status, HTTP_OK);
  const zeile = await abgehobenUnd(t, callId);
  pruefeFristAbAbheben(zeile, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
  await agentAngewaehlt(t, callId);
  await uhrVorstellen(umgebung.srv, GESPRAECH_61_S * MS_JE_SEKUNDE);
  assert.equal((await telnyxEreignis(callId, "call.hangup")).status, HTTP_OK);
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

async function gebuchteMinutenDesKunden() {
  const {
    rows: [{ minuten }],
  } = await umgebung.srv.sql(GEBUCHT_SQL, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE]);
  return minuten;
}

test("Ausgehend, 3 Restminuten: nach 180 s ab dem Abheben beendet Hermes den Anruf mit dem Kappungsgrund, bucht 3 Minuten, danach sind die Restminuten 0", GRENZE, async (t) => {
  await uhrAnhalten(umgebung.srv);
  const callId = await kundeRuftAus();
  await uhrVorstellen(umgebung.srv, KLINGELZEIT_S * MS_JE_SEKUNDE);
  assert.equal((await hebeAb(umgebung.srv, umgebung.signer, callId)).status, HTTP_OK);
  pruefeFristAbAbheben(await abgehobenUnd(t, callId), DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
  await agentAngewaehlt(t, callId);
  await uhrVorstellen(umgebung.srv, (DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE + 1) * MS_JE_SEKUNDE);
  await umgebung.srv.sql(FRIST_JETZT_FAELLIG_SQL, [callId]);
  const ende = await umgebung.srv.warteBis(t, async () => {
    const buchungen = await buchungenVon(callId);
    return buchungen.length > 0 ? buchungen : null;
  });

  const zeile = await umgebung.srv.sql("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
  assert.equal(zeile.rows[0].failure_reason, KAPPUNGSGRUND, "Hermes beendet den Anruf an der Hoechstdauer der Restminuten");
  assert.equal(ende.length, 1, "der Anruf wird genau einmal gebucht");
  assert.equal(Number(ende[0].quantity), DREI_RESTMINUTEN, "gebucht werden die 3 Restminuten ab dem Abheben");
  assert.equal(await gebuchteMinutenDesKunden(), KONTINGENT_STARTER, "danach sind die Restminuten 0");
});

test("Ausgehend: beim Waehlen bekommt Telnyx time_limit_secs = 7200 als Rueckhalt, falls der Fristenlauf ausfaellt", GRENZE, async () => {
  await kundeRuftAus();
  const [wahl] = umgebung.attrappe.waehlaufrufe.filter((aufruf) => String(aufruf.command_id ?? "").startsWith("vorspann-") && !String(aufruf.command_id).endsWith("-el"));
  assert.ok(wahl, "Vorbedingung: Hermes waehlt den Angerufenen ueber Telnyx");
  assert.equal(wahl.time_limit_secs, ELEVENLABS_HOECHSTDAUER_S, "die Wahl traegt den ElevenLabs-Hoechstwert als Zeitgrenze beim Anbieter, nicht keine");
});

test("Ausgehend: sind die Restminuten beim Abheben 0, legt Hermes sofort auf und spielt keinen Vorspann", GRENZE, async (t) => {
  const callId = await kundeRuftAus();
  await anrufLaeuftInAnderemProzess(LAUFEND_SEIT_DREI_MINUTEN_S);
  assert.equal((await hebeAb(umgebung.srv, umgebung.signer, callId)).status, HTTP_OK);
  await umgebung.srv.warteBis(t, () => aktionenAm(callId, "hangup").length > 0 || aktionenAm(callId, "playback_start").length > 0);

  assert.equal(aktionenAm(callId, "playback_start").length, 0, "bei 0 Restminuten beim Abheben startet kein Vorspann");
  assert.equal(aktionenAm(callId, "hangup").length, 1, "bei 0 Restminuten beim Abheben legt Hermes das Bein des Angerufenen auf");
  await umgebung.srv.warteBis(t, async () => (await anrufzeile(callId)).status !== "active");
});

test("Ausgehend, Betreiber: call.answered setzt maxDurationS = 7200 und die Frist 7200 s ab dem Abheben", GRENZE, async (t) => {
  await uhrAnhalten(umgebung.srv);
  const callId = await betreiberRuftAus();
  await uhrVorstellen(umgebung.srv, KLINGELZEIT_S * MS_JE_SEKUNDE);
  assert.equal((await hebeAb(umgebung.srv, umgebung.signer, callId)).status, HTTP_OK);
  const zeile = await abgehobenUnd(t, callId);

  assert.equal(zeile.max_duration_s, ELEVENLABS_HOECHSTDAUER_S, "der Betreiber bekommt beim Abheben den ElevenLabs-Hoechstwert 7200 s");
  pruefeFristAbAbheben(zeile, ELEVENLABS_HOECHSTDAUER_S);
});

test("Eingehend, 3 Restminuten: Hermes nimmt an, maxDurationS = 180 und die Frist 180 s ab der Annahme", GRENZE, async (t) => {
  const callId = await eingehenderAnruf(KUNDENNUMMER);
  const zeile = await angenommen(t, callId);

  assert.ok(zeile.answered_at, "Vorbedingung: Hermes hat den Anruf angenommen");
  assert.equal(zeile.max_duration_s, DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE, "maxDurationS = 3 Restminuten x 60 s bei der Annahme");
  pruefeFristAbAbheben(await fristGeschrieben(t, callId), DREI_RESTMINUTEN * SEKUNDEN_JE_MINUTE);
});

test("Eingehend, Betreiber: keine Minutenpruefung, maxDurationS = 7200 und die Frist 7200 s ab der Annahme", GRENZE, async (t) => {
  const callId = await eingehenderAnruf(OWNER_TEST_NUMBER.e164);
  const zeile = await angenommen(t, callId);

  assert.equal(zeile.max_duration_s, ELEVENLABS_HOECHSTDAUER_S, "der Betreiber bekommt bei der Annahme den ElevenLabs-Hoechstwert 7200 s");
  pruefeFristAbAbheben(await fristGeschrieben(t, callId), ELEVENLABS_HOECHSTDAUER_S);
});
