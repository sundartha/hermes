import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
const START_ZEITGRENZE_MS = 120_000;
const WENIGE_TAKTE_ZEITGRENZE_MS = 30_000;
const GRENZE = { timeout: WENIGE_TAKTE_ZEITGRENZE_MS };
const MIT_START = { timeout: START_ZEITGRENZE_MS };
const MS_JE_SEKUNDE = 1_000;
const WARTEFRIST_S = 120;
const ANSAGE_S = 5;
const WAEHLBEFEHL_S = 8;
const KLINGELZEIT_S = 75;
const PUFFER_S = 60;
const GRENZE_NICHT_ABGEHOBEN_S = WARTEFRIST_S + ANSAGE_S + WAEHLBEFEHL_S + KLINGELZEIT_S + PUFFER_S;
const LANGE_HER_S = 400;
const TAKT_MS = 50;
const HTTP_OK = 200;
const START_UNKLAR = "result-unknown:start-unclear";
const NICHT_ERREICHT = "no-answer";
const LANGE_HOECHSTDAUER_S = 1_800;

const BETREIBER = seedCall().tenantId;
const EINGANG_MANDANT = "t_9011_eingang";
const LIMIT_MANDANT = "t_9011_limit";

const ausgehend = (id, overrides = {}) =>
  seedCall({
    id,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    status: "active",
    answeredAt: null,
    startedAt: isoVor(LANGE_HER_S),
    ...overrides,
  });

const eingehend = (id, overrides = {}) =>
  seedCall({
    id,
    provider: "telnyx",
    direction: "inbound",
    status: "active",
    twilioSid: `CA_${id}`,
    answeredAt: null,
    ...overrides,
  });
const NIE_GEWAEHLT = ausgehend("call_9011_nie_gewaehlt");
const WARTEND = ausgehend("call_9011_wartend");
const OHNE_KENNUNG = ausgehend("call_9011_ohne_kennung");
const KLINGELND = ausgehend("call_9011_klingelnd", { callControlId: "cc_9011_klingelnd" });
const KLINGELT_SEIT_60_S = ausgehend("call_9011_jung_klingelnd", { callControlId: "cc_9011_jung_klingelnd", startedAt: isoVor(60) });
const WARTET_SEIT_100_S = ausgehend("call_9011_jung_wartend", { startedAt: isoVor(100) });
const ABGEHOBEN = ausgehend("call_9011_abgehoben", {
  callControlId: "cc_9011_abgehoben",
  answeredAt: isoVor(LANGE_HER_S - 10),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});
const EINGEHEND = eingehend("call_9011_eingehend", { tenantId: EINGANG_MANDANT, startedAt: isoVor(GRENZE_NICHT_ABGEHOBEN_S + 60) });
const LIMIT_EINGEHEND = eingehend("call_9011_limit_eingehend", { tenantId: LIMIT_MANDANT, startedAt: isoVor(LANGE_HER_S + 200) });
const LIMIT_AUSGEHEND = ausgehend("call_9011_limit_ausgehend", { tenantId: LIMIT_MANDANT });

const umgebung = {};

const mandant = (id) => ({ id, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME });

function hermesUmgebung(kennung) {
  return {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung }),
    FRISTEN_TAKT_MS: String(TAKT_MS),
    FRISTEN_LIMIT_JE_MANDANT: "1",
  };
}

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const seed = seedState({
    tenants: [mandant(BETREIBER), mandant(EINGANG_MANDANT), mandant(LIMIT_MANDANT)],
    calls: [NIE_GEWAEHLT, WARTEND, OHNE_KENNUNG, KLINGELND, KLINGELT_SEIT_60_S, WARTET_SEIT_100_S, ABGEHOBEN, EINGEHEND, LIMIT_EINGEHEND, LIMIT_AUSGEHEND],
  });
  umgebung.srv = await starteHermesAufTestdatenbank({ env: hermesUmgebung("9011-h1"), seed });
}, MIT_START);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const ENDE_SQL = `SELECT c.status, c.failure_reason, c.started_at, c.ended_at,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS minuten
  FROM call c WHERE c.id = $1`;

async function anrufende(srv, callId) {
  const {
    rows: [zeile],
  } = await srv.sql(ENDE_SQL, [callId]);
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    beginn: zeile.started_at && new Date(zeile.started_at).toISOString(),
    ende: zeile.ended_at && new Date(zeile.ended_at).toISOString(),
    minuten: zeile.minuten,
  };
}

const beendet = (t, srv, callId) =>
  srv.warteBis(t, async () => {
    const ende = await anrufende(srv, callId);
    return ende.status !== "active" && ende;
  });

const ueberfaellige = () => [NIE_GEWAEHLT, WARTEND, OHNE_KENNUNG, KLINGELND, LIMIT_AUSGEHEND];

async function fristenlaufHatAlleUeberfaelligenBeendet(t) {
  for (const anruf of ueberfaellige()) await beendet(t, umgebung.srv, anruf.id);
}

const auflegePfade = () => umgebung.attrappe.pfade.filter((pfad) => pfad.endsWith("/actions/hangup"));
const auflegenFuer = (leitung) => auflegePfade().filter((pfad) => pfad === `/v2/calls/${leitung}/actions/hangup`).length;

async function imApi(callId, srv = umgebung.srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

function meldeAufgelegt(callId, leitung) {
  const roh = JSON.stringify({ data: { id: `evt-9011-${callId}`, event_type: "call.hangup", payload: { call_control_id: leitung, hangup_cause: "normal_clearing" } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

test("9011 H1 K1: ein ausgehender Anruf ohne Abheben und ohne Leitungskennung, aelter als Warte- und Klingelzeit, endet nach einem Neustart als failed mit unklarem Start, ohne Auflegebefehl und ohne gebuchte Minute", GRENZE, async (t) => {
  for (const anruf of [NIE_GEWAEHLT, WARTEND, OHNE_KENNUNG]) {
    const ende = await beendet(t, umgebung.srv, anruf.id);
    assert.equal(ende.status, "failed", `${anruf.id}: der Anruf endet als failed`);
    assert.equal(ende.grund, START_UNKLAR, `${anruf.id}: ohne Leitungskennung weiss Hermes nicht, ob gewaehlt wurde`);
    assert.equal(ende.minuten, 0, `${anruf.id}: ein nicht abgehobener Anruf bucht keine Sprachminute`);
    const sicht = await imApi(anruf.id);
    assert.equal(sicht.status, "failed", `${anruf.id}: GET /api/calls/:id zeigt das Ende`);
    assert.equal(sicht.failureReason, START_UNKLAR, `${anruf.id}: GET /api/calls/:id zeigt den Grund`);
  }
  assert.deepEqual(
    auflegePfade().filter((pfad) => pfad !== `/v2/calls/${KLINGELND.callControlId}/actions/hangup`),
    [],
    "fuer Anrufe ohne Leitungskennung geht kein Auflegebefehl an Telnyx",
  );
});

test("9011 H1 K2: ein ausgehender Anruf mit Leitungskennung, aber ohne Vorspann-Zustand (Klingelfrist verloren), endet als failed/no-answer, legt die Leitung bei Telnyx auf und bucht keine Minute", GRENZE, async (t) => {
  const ende = await beendet(t, umgebung.srv, KLINGELND.id);
  assert.equal(ende.status, "failed");
  assert.equal(ende.grund, NICHT_ERREICHT, "mit Leitungskennung hat es geklingelt, aber niemand hat abgenommen");
  assert.equal(ende.minuten, 0, "ein nicht abgehobener Anruf bucht keine Sprachminute");
  await umgebung.srv.warteBis(t, () => auflegenFuer(KLINGELND.callControlId) >= 1);
  const sicht = await imApi(KLINGELND.id);
  assert.equal(sicht.status, "failed");
  assert.equal(sicht.failureReason, NICHT_ERREICHT);
});

test("9011 H1 K7: bei einem Platz je Mandant und Takt verdraengt ein aelterer eingehender Anruf ohne Abheben den faelligen ausgehenden desselben Mandanten nicht", GRENZE, async (t) => {
  const ende = await beendet(t, umgebung.srv, LIMIT_AUSGEHEND.id);
  assert.equal(ende.status, "failed");
  assert.equal(ende.grund, START_UNKLAR);
  assert.equal((await anrufende(umgebung.srv, LIMIT_EINGEHEND.id)).status, "active", "der eingehende Anruf faellt nicht unter die Grenze fuer nicht abgehobene ausgehende");
});

test("9011 H1 K3: ein nicht abgehobener ausgehender Anruf innerhalb der Warte- und Klingelzeit bleibt active, auch ein wartender nach 100 s, und es geht kein Befehl hinaus", GRENZE, async (t) => {
  await fristenlaufHatAlleUeberfaelligenBeendet(t);
  assert.equal((await anrufende(umgebung.srv, KLINGELT_SEIT_60_S.id)).status, "active", "nach 60 s Klingeln laeuft die Klingelzeit noch");
  assert.equal((await anrufende(umgebung.srv, WARTET_SEIT_100_S.id)).status, "active", "nach 100 s Warten laeuft die volle Wartezeit noch");
  assert.equal(auflegenFuer(KLINGELT_SEIT_60_S.callControlId), 0, "fuer den klingelnden Anruf geht kein Auflegebefehl hinaus");
});

test("9011 H1 K4: ein abgehobener ausgehender Anruf mit Restminuten bleibt active, auch wenn er laenger als die Klingelzeit zurueck begonnen hat", GRENZE, async (t) => {
  await fristenlaufHatAlleUeberfaelligenBeendet(t);
  assert.equal((await anrufende(umgebung.srv, ABGEHOBEN.id)).status, "active");
  assert.equal(auflegenFuer(ABGEHOBEN.callControlId), 0, "ein laufendes Gespraech wird nicht aufgelegt");
});

test("9011 H1 K5: ein eingehender Anruf ohne gespeichertes Abheben bleibt active, auch 60 s nach der Grenze fuer ausgehende", GRENZE, async (t) => {
  await fristenlaufHatAlleUeberfaelligenBeendet(t);
  assert.equal((await anrufende(umgebung.srv, EINGEHEND.id)).status, "active");
});

test("9011 H1 K6: ein spaetes call.hangup nach dem Ende aendert Status, Grund, Ende und gebuchte Minuten nicht", GRENZE, async (t) => {
  const ohneKennung = await beendet(t, umgebung.srv, OHNE_KENNUNG.id);
  const klingelnd = await beendet(t, umgebung.srv, KLINGELND.id);

  await meldeAufgelegt(OHNE_KENNUNG.id, "cc_9011_spaet_gemeldet");
  await meldeAufgelegt(KLINGELND.id, KLINGELND.callControlId);
  await umgebung.srv.hintergrund.abwarten();

  assert.deepEqual(await anrufende(umgebung.srv, OHNE_KENNUNG.id), ohneKennung);
  assert.deepEqual(await anrufende(umgebung.srv, KLINGELND.id), klingelnd);
});

test("9011 H1 K8: die Grenze zaehlt nach Hermes' Uhr, und das Ende steht auf dem Moment des Beendens, nicht auf dem Beginn", MIT_START, async (t) => {
  const anruf = ausgehend("call_9011_app_uhr", { startedAt: isoVor(0) });
  const srv = await starteHermesAufTestdatenbank({
    env: hermesUmgebung("9011-h1-uhr"),
    seed: seedState({ tenants: [mandant(BETREIBER)], calls: [anruf] }),
  });
  t.after(() => srv.stop());

  await uhrAnhalten(srv);
  assert.equal((await anrufende(srv, anruf.id)).status, "active", "ein frischer Anruf ist active");

  const VORGESTELLT_S = GRENZE_NICHT_ABGEHOBEN_S + 30;
  await uhrVorstellen(srv, VORGESTELLT_S * MS_JE_SEKUNDE);
  const ende = await beendet(t, srv, anruf.id);

  assert.equal(ende.status, "failed");
  assert.equal(ende.grund, START_UNKLAR);
  const abstandS = (Date.parse(ende.ende) - Date.parse(ende.beginn)) / MS_JE_SEKUNDE;
  assert.ok(abstandS >= VORGESTELLT_S, `ended_at liegt auf Hermes' Uhr beim Beenden, mindestens ${VORGESTELLT_S} s nach started_at (gemessen ${abstandS} s)`);
  assert.ok(abstandS < VORGESTELLT_S + 60, `ended_at liegt nicht spaeter als der Moment des Beendens (gemessen ${abstandS} s)`);
  assert.equal(ende.minuten, 0, "ein nicht abgehobener Anruf bucht keine Minute");
});

const ZEUGEN_MANDANT = "t_9160_zeugen";
const KURZ_VOR_GRENZE_S = 265;
const KURZ_NACH_GRENZE_S = 10;
const NICHT_ABGEHOBEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile, started_at)
  VALUES ($1, $2, $3, 'outbound', 'active', 'telnyx', $4, $5)`;

const nichtAbgehobenAnlegen = (srv, { id, tenantId, startedAt }) =>
  srv.sql(NICHT_ABGEHOBEN_SQL, [id, tenantId, `token-${id}`, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, startedAt]);

test("9160 K9/K10: ein nicht abgehobener ausgehender Anruf ohne Leitungskennung bleibt nach 265 s auf Hermes' Uhr active, waehrend aeltere schon enden, und endet nach gut 268 s als failed mit unklarem Start ohne Minute", MIT_START, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: hermesUmgebung("9160-h1-grenze"),
    seed: seedState({ tenants: [mandant(BETREIBER), mandant(ZEUGEN_MANDANT)], calls: [] }),
  });
  t.after(() => srv.stop());

  await uhrAnhalten(srv);
  const beginnMs = Date.parse(isoVor(0));
  const ziel = { id: "call_9160_ziel", tenantId: BETREIBER, startedAt: new Date(beginnMs).toISOString() };
  const zeugeErsterTakt = { id: "call_9160_zeuge_1", tenantId: ZEUGEN_MANDANT, startedAt: isoVor(10, beginnMs) };
  const zeugeZweiterTakt = { id: "call_9160_zeuge_2", tenantId: ZEUGEN_MANDANT, startedAt: isoVor(8, beginnMs) };
  for (const anruf of [ziel, zeugeErsterTakt, zeugeZweiterTakt]) await nichtAbgehobenAnlegen(srv, anruf);
  const auflegenVorher = auflegePfade().length;

  await uhrVorstellen(srv, KURZ_VOR_GRENZE_S * MS_JE_SEKUNDE);
  const zeuge = await beendet(t, srv, zeugeErsterTakt.id);
  assert.equal(zeuge.status, "failed", "ein Anruf, der seit 275 s ohne Abheben laeuft, ist ueber der Grenze und endet");
  assert.equal(zeuge.grund, START_UNKLAR);
  await beendet(t, srv, zeugeZweiterTakt.id);

  assert.equal((await anrufende(srv, ziel.id)).status, "active", "nach 265 s laeuft die Warte- und Klingelzeit samt Puffer (268 s) noch, der Anruf darf nicht enden");
  assert.equal((await imApi(ziel.id, srv)).status, "active", "GET /api/calls/:id zeigt den Anruf nach 265 s als active");
  assert.equal(auflegePfade().length, auflegenVorher, "fuer Anrufe ohne Leitungskennung geht kein Auflegebefehl an Telnyx");

  await uhrVorstellen(srv, KURZ_NACH_GRENZE_S * MS_JE_SEKUNDE);
  const ende = await beendet(t, srv, ziel.id);
  assert.equal(ende.status, "failed", "nach mehr als 268 s ohne Abheben endet der Anruf");
  assert.equal(ende.grund, START_UNKLAR, "ohne Leitungskennung weiss Hermes nicht, ob gewaehlt wurde");
  assert.equal(ende.minuten, 0, "ein nicht abgehobener Anruf bucht keine Sprachminute");
  const sicht = await imApi(ziel.id, srv);
  assert.equal(sicht.status, "failed");
  assert.equal(sicht.failureReason, START_UNKLAR);
});

test("Storniert der Kunde einen nie abgehobenen Anruf, dessen Ende Hermes nach der Klingelzeit nicht speichern konnte, ist der Anruf storniert und zeigt keinen Fehlergrund", GRENZE, async (t) => {
  const { srv } = umgebung;
  const callId = "call_10012_storniert";
  const endeScheitert = await stoereDatenbank(t, srv.sql, { tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${callId}' AND NEW.status = 'failed'` });
  await nichtAbgehobenAnlegen(srv, { id: callId, tenantId: BETREIBER, startedAt: isoVor(LANGE_HER_S) });
  await srv.warteBis(t, async () => (await endeScheitert.treffer()) > 0);

  const storno = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(storno.status, HTTP_OK, await storno.text());

  const sicht = await imApi(callId);
  assert.equal(sicht.status, "cancelled");
  assert.equal(sicht.failureReason, null, "die Klingelzeit hat den Anruf nicht beendet, also nennt er ihren Grund nicht");
});
