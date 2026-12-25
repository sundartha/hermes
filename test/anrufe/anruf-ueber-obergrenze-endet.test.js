import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const START_ZEITGRENZE_MS = 120_000;
const WENIGE_TAKTE_ZEITGRENZE_MS = 30_000;
const GRENZE = { timeout: WENIGE_TAKTE_ZEITGRENZE_MS };
const MIT_START = { timeout: START_ZEITGRENZE_MS };
const TAKT_MS = 50;
const MS_JE_SEKUNDE = 1_000;
const MS_JE_MINUTE = 60_000;
const TOLERANZ_MS = 1_000;
const HTTP_OK = 200;
const KAPPUNG = "max-duration-cap";

const OBERGRENZE_AUSGEHEND_S = 7_200;
const OBERGRENZE_EINGEHEND_S = 7_200;
const KLEMME_EINGEHEND_S = 14_400;
const PUFFER_S = 120;
const UEBER_GRENZE_S = OBERGRENZE_AUSGEHEND_S + PUFFER_S + 80;
const UEBER_KLEMME_S = KLEMME_EINGEHEND_S + PUFFER_S + 80;
const ZWISCHEN_GRENZE_UND_KLEMME_S = 10_000;
const RESTMINUTEN_HOECHSTDAUER_S = 100_000;
const STUNDE_S = 3_600;
const EIGENE_HOECHSTDAUER_S = 300;
const ABGEHOBEN_VOR_S = 600;

const BETREIBER = seedCall().tenantId;
const OHNE_MINUTEN_MANDANT = "t_9011_h3_ohne_minuten";
const ENDE_SPAETESTENS_MS = 15_000;

const ausgehendAbgehoben = (name, { abgehobenVorS, ...overrides }) =>
  seedCall({
    id: `call_9011_h3_${name}`,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    status: "active",
    callControlId: `cc_9011_h3_${name}`,
    elCallControlId: `cc_9011_h3_${name}_el`,
    startedAt: isoVor(abgehobenVorS + 10),
    answeredAt: isoVor(abgehobenVorS),
    maxDurationS: RESTMINUTEN_HOECHSTDAUER_S,
    ...overrides,
  });

const eingehend = (name, overrides = {}) =>
  seedCall({
    id: `call_9011_h3_${name}`,
    provider: "telnyx",
    direction: "inbound",
    status: "active",
    twilioSid: `CA_9011_h3_${name}`,
    answeredAt: null,
    maxDurationS: null,
    ...overrides,
  });

const UEBER_OBERGRENZE = ausgehendAbgehoben("ueber_obergrenze", { abgehobenVorS: UEBER_GRENZE_S });
const MIT_RESTMINUTEN = ausgehendAbgehoben("restminuten", { abgehobenVorS: STUNDE_S });
const EINGEHEND_UEBER_GRENZE = eingehend("eingehend_ueber_grenze", { startedAt: isoVor(OBERGRENZE_EINGEHEND_S + PUFFER_S + 80) });
const EINGEHEND_UEBER_KLEMME = eingehend("eingehend_ueber_klemme", { startedAt: isoVor(UEBER_KLEMME_S), maxDurationS: 20_000 });
const EINGEHEND_UNTER_KLEMME = eingehend("eingehend_unter_klemme", { startedAt: isoVor(ZWISCHEN_GRENZE_UND_KLEMME_S), maxDurationS: 20_000 });
const EINGEHEND_STUNDE = eingehend("eingehend_stunde", { startedAt: isoVor(STUNDE_S) });
const EINGEHEND_HOECHSTDAUER_FAELLIG = eingehend("eingehend_hoechstdauer", {
  startedAt: isoVor(ABGEHOBEN_VOR_S),
  answeredAt: isoVor(ABGEHOBEN_VOR_S),
  maxDurationS: EIGENE_HOECHSTDAUER_S,
});
const OHNE_RESTMINUTEN = ausgehendAbgehoben("ohne_restminuten", { tenantId: OHNE_MINUTEN_MANDANT, abgehobenVorS: ABGEHOBEN_VOR_S });
const LIMIT_EINGEHEND = eingehend("limit_eingehend", { startedAt: isoVor(ZWISCHEN_GRENZE_UND_KLEMME_S), maxDurationS: 20_000 });
const LIMIT_AUSGEHEND = ausgehendAbgehoben("limit_ausgehend", { abgehobenVorS: UEBER_GRENZE_S });

const umgebung = {};

const mandant = (id) => ({ id, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME });

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const seed = seedState({
    tenants: [mandant(BETREIBER), mandant(OHNE_MINUTEN_MANDANT)],
    calls: [
      UEBER_OBERGRENZE,
      MIT_RESTMINUTEN,
      EINGEHEND_UEBER_GRENZE,
      EINGEHEND_UEBER_KLEMME,
      EINGEHEND_UNTER_KLEMME,
      EINGEHEND_STUNDE,
      EINGEHEND_HOECHSTDAUER_FAELLIG,
      OHNE_RESTMINUTEN,
    ],
  });
  umgebung.srv = await starteHermesAufPglite({ env: hermesUmgebung("9011-h3"), seed });
}, MIT_START);

function hermesUmgebung(kennung) {
  return {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung }),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    FRISTEN_LIMIT_JE_MANDANT: "1",
  };
}

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const ENDE_SQL = `SELECT c.status, c.failure_reason, c.started_at, c.answered_at, c.ended_at,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS minuten
  FROM call c WHERE c.id = $1`;

const alsMs = (wert) => (wert ? new Date(wert).getTime() : null);

async function anrufende(callId, srv = umgebung.srv) {
  const {
    rows: [zeile],
  } = await srv.sql(ENDE_SQL, [callId]);
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    beginn: alsMs(zeile.started_at),
    abgehoben: alsMs(zeile.answered_at),
    ende: alsMs(zeile.ended_at),
    minuten: zeile.minuten,
  };
}

async function beendet(callId, srv = umgebung.srv) {
  const signal = AbortSignal.timeout(ENDE_SPAETESTENS_MS);
  await srv.warteBis({ signal }, async () => (await anrufende(callId, srv)).status !== "active").catch((fehler) => {
    if (!signal.aborted) throw fehler;
  });
  return anrufende(callId, srv);
}

const ueberfaellige = () => [UEBER_OBERGRENZE, EINGEHEND_UEBER_GRENZE, EINGEHEND_UEBER_KLEMME, EINGEHEND_HOECHSTDAUER_FAELLIG, OHNE_RESTMINUTEN];

async function alleUeberfaelligenBeendet() {
  await Promise.all(ueberfaellige().map((anruf) => beendet(anruf.id)));
}

const auflegePfade = () => umgebung.attrappe.pfade;
const auflegenFuer = (leitung) => auflegePfade().filter((pfad) => pfad === `/v2/calls/${leitung}/actions/hangup`).length;

function endetAnDerObergrenze(ende, { anker, grenzeS, wer }) {
  assert.equal(ende.status, "failed", `${wer}: kommt von Telnyx nichts mehr, endet der Anruf ueber der Obergrenze seiner Leitung, statt auf active zu bleiben`);
  assert.equal(ende.grund, KAPPUNG, `${wer}: der Grund ist die Kappung an der Hoechstdauer`);
  const erwartet = anker + grenzeS * MS_JE_SEKUNDE;
  assert.ok(
    Math.abs(ende.ende - erwartet) <= TOLERANZ_MS,
    `${wer}: ended_at liegt auf der Obergrenze bei Telnyx (${new Date(erwartet).toISOString()}), nicht auf dem Moment des Beendens; gelesen ${new Date(ende.ende).toISOString()}`,
  );
}

function signiert(pfad, roh, typ) {
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": typ, "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

const meldeAufgelegt = (call) =>
  signiert(
    `/voice/vorspann?callId=${call.id}`,
    JSON.stringify({ data: { id: `evt-9011-h3-${call.id}`, event_type: "call.hangup", payload: { call_control_id: call.callControlId, hangup_cause: "normal_clearing" } } }),
    "application/json",
  );

const meldeEndstatus = (call) =>
  signiert(`/voice/status?callId=${call.id}`, new URLSearchParams({ CallSid: call.twilioSid, CallStatus: "completed" }).toString(), "application/x-www-form-urlencoded");

test("9011 H3 K1: ein abgehobener ausgehender Anruf mit grosser Hoechstdauer, abgehoben vor mehr als 7200 s + 120 s und ohne Nachricht von Telnyx, endet nach einem Neustart failed/max-duration-cap mit Ende bei answered_at + 7200 s, bucht hoechstens 120 Minuten und legt beide Leitungen auf", GRENZE, async (t) => {
  const ende = await beendet(UEBER_OBERGRENZE.id);
  endetAnDerObergrenze(ende, { anker: ende.abgehoben, grenzeS: OBERGRENZE_AUSGEHEND_S, wer: UEBER_OBERGRENZE.id });
  assert.equal(ende.minuten, Math.ceil((ende.ende - ende.abgehoben) / MS_JE_MINUTE), "gebucht werden die Minuten von answered_at bis zur Obergrenze");
  assert.ok(ende.minuten <= OBERGRENZE_AUSGEHEND_S / 60, `hoechstens 120 Minuten, gebucht ${ende.minuten}`);
  await umgebung.srv.warteBis(t, () => auflegenFuer(UEBER_OBERGRENZE.callControlId) >= 1 && auflegenFuer(UEBER_OBERGRENZE.elCallControlId) >= 1);
});

test("9011 H3 K2: ein eingehender Anruf ohne answered_at, der laenger laeuft als seine Grenze bei Telnyx plus 120 s, endet mit ended_at = Beginn + Grenze, auch wenn seine eigene Hoechstdauer ueber der Klemme von 14400 s liegt", GRENZE, async () => {
  const ohneEigene = await beendet(EINGEHEND_UEBER_GRENZE.id);
  endetAnDerObergrenze(ohneEigene, { anker: ohneEigene.beginn, grenzeS: OBERGRENZE_EINGEHEND_S, wer: EINGEHEND_UEBER_GRENZE.id });
  const geklemmt = await beendet(EINGEHEND_UEBER_KLEMME.id);
  endetAnDerObergrenze(geklemmt, { anker: geklemmt.beginn, grenzeS: KLEMME_EINGEHEND_S, wer: EINGEHEND_UEBER_KLEMME.id });
});

test("9011 H3 K3: ein ausgehendes Gespraech mit Restminuten (abgehoben vor einer Stunde) und eingehende Anrufe unter ihrer Grenze bei Telnyx laufen weiter, ohne Auflegebefehl", GRENZE, async () => {
  await alleUeberfaelligenBeendet();
  assert.equal((await anrufende(MIT_RESTMINUTEN.id)).status, "active", "ein Gespraech mit Restminuten und lebender Leitung wird nie beendet");
  assert.equal(auflegenFuer(MIT_RESTMINUTEN.callControlId), 0, "ein laufendes Gespraech wird nicht aufgelegt");
  assert.equal(auflegenFuer(MIT_RESTMINUTEN.elCallControlId), 0, "ein laufendes Gespraech wird nicht aufgelegt");
  assert.equal((await anrufende(EINGEHEND_STUNDE.id)).status, "active", "ein eingehender Anruf nach einer Stunde liegt unter 7200 s");
  assert.equal((await anrufende(EINGEHEND_UNTER_KLEMME.id)).status, "active", "ein eingehender Anruf mit Hoechstdauer 20000 s hat bei Telnyx 14400 s, nach 10000 s laeuft er noch");
});

test("9011 H3 K4: ein eingehender Anruf mit faelliger Hoechstdauer und ein verbundener ausgehender ohne Restminuten enden nach einem Neustart wie bisher (heutiger Stand)", GRENZE, async () => {
  const hoechstdauer = await beendet(EINGEHEND_HOECHSTDAUER_FAELLIG.id);
  assert.equal(hoechstdauer.status, "completed", "an der eigenen Hoechstdauer endet ein abgehobener Anruf wie bisher als completed");
  assert.equal(hoechstdauer.grund, KAPPUNG);
  const erwartet = hoechstdauer.abgehoben + EIGENE_HOECHSTDAUER_S * MS_JE_SEKUNDE;
  assert.ok(Math.abs(hoechstdauer.ende - erwartet) <= TOLERANZ_MS, `ended_at liegt auf answered_at + Hoechstdauer (${new Date(erwartet).toISOString()}), gelesen ${new Date(hoechstdauer.ende).toISOString()}`);

  const ohneMinuten = await beendet(OHNE_RESTMINUTEN.id);
  assert.deepEqual({ status: ohneMinuten.status, grund: ohneMinuten.grund }, { status: "completed", grund: "budget-exhausted" }, "ein verbundener Anruf ohne Restminuten endet wie bisher ueber die Minutenwache");
});

test("9011 H3 K5: ein spaetes call.hangup oder /voice/status nach dem Ende an der Obergrenze aendert Status, Grund, Ende und gebuchte Minuten nicht", GRENZE, async () => {
  const [ausgehend, eingehendEnde] = await Promise.all([beendet(UEBER_OBERGRENZE.id), beendet(EINGEHEND_UEBER_GRENZE.id)]);
  assert.equal(ausgehend.status, "failed", "Vorbedingung: der ausgehende Anruf ist an der Obergrenze beendet");
  assert.equal(eingehendEnde.status, "failed", "Vorbedingung: der eingehende Anruf ist an der Obergrenze beendet");

  assert.equal((await meldeAufgelegt(UEBER_OBERGRENZE)).status, HTTP_OK);
  assert.equal((await meldeEndstatus(EINGEHEND_UEBER_GRENZE)).status, HTTP_OK);
  await umgebung.srv.abschlussAbwarten();

  assert.deepEqual(await anrufende(UEBER_OBERGRENZE.id), ausgehend);
  assert.deepEqual(await anrufende(EINGEHEND_UEBER_GRENZE.id), eingehendEnde);
});

test("9011 H3 K6: bei einem Platz je Mandant und Takt verdraengt ein aelterer eingehender Anruf unter seiner Klemme den ausgehenden ueber der Obergrenze desselben Mandanten nicht", MIT_START, async (t) => {
  const srv = await starteHermesAufPglite({
    env: hermesUmgebung("9011-h3-limit"),
    seed: seedState({ tenants: [mandant(BETREIBER)], calls: [LIMIT_EINGEHEND, LIMIT_AUSGEHEND] }),
  });
  t.after(() => srv.stop());

  const ende = await beendet(LIMIT_AUSGEHEND.id, srv);
  endetAnDerObergrenze(ende, { anker: ende.abgehoben, grenzeS: OBERGRENZE_AUSGEHEND_S, wer: LIMIT_AUSGEHEND.id });
  assert.equal((await anrufende(LIMIT_EINGEHEND.id, srv)).status, "active", "der eingehende Anruf liegt noch unter seiner Grenze bei Telnyx (14400 s)");
});
