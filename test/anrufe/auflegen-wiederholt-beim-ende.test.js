import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL, TELNYX_AUFLEGEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteAttrappe } from "./attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_SERVER_FEHLER = 500;
const WAHLFRIST_MS = 8_000;
const AUDIO_BYTES = 200_000;
const WAHL_PFAD = "/v2/calls";
const TEXML_ANRUF = "/Calls/";
const TAKT_MS = 40;
const ERNEUT_MS = 300;
const STILLE_MS = 3 * ERNEUT_MS + 3 * TAKT_MS;
const ZWEITER_BEFEHL_SPAETESTENS_MS = 8 * ERNEUT_MS + 2_000;
const SCHEITERT = Object.freeze({ status: HTTP_SERVER_FEHLER, code: "10007" });
const SCHON_BEENDET = Object.freeze({ status: HTTP_NICHT_VERARBEITBAR, code: "90018" });
const ERST_SCHEITERN_DANN_SCHON_BEENDET = Object.freeze([SCHEITERT, SCHON_BEENDET]);
const ENDGRUND_MINUTEN_AUFGEBRAUCHT = "budget-exhausted";

const KUNDE_OHNE_MINUTEN = "t_9010_ohne_minuten";
const LAEUFT_SEIT_S = 90;
const HOECHSTDAUER_S = 60;
const HOECHSTDAUER_ERREICHT_IN_S = 2;
const LANGE_HOECHSTDAUER_S = 1_800;

const ABBRUCH = seedCall({
  id: "call_9010_abbruch",
  provider: "telnyx",
  costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  status: "active",
  callControlId: "cc_9010_abbruch",
  elCallControlId: "cc_9010_abbruch_el",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const NUR_TEXML = seedCall({
  id: "call_9010_nur_texml",
  provider: "telnyx",
  direction: "inbound",
  status: "active",
  twilioSid: "CA_9010_nur_texml",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const MIT_LEITUNG_UND_SID = seedCall({
  id: "call_9010_leitung_und_sid",
  provider: "telnyx",
  status: "active",
  callControlId: "cc_9010_leitung_und_sid",
  twilioSid: "CA_9010_leitung_und_sid",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const OHNE_KENNUNG = seedCall({
  id: "call_9010_ohne_kennung",
  provider: "telnyx",
  status: "active",
  startedAt: isoVor(LAEUFT_SEIT_S),
  answeredAt: isoVor(LAEUFT_SEIT_S),
  maxDurationS: LANGE_HOECHSTDAUER_S,
});

const umgebung = {};
const telnyx = { anfragen: [], auflegen: [], texml: [], gewaehlt: [], antworten: new Map(), gewaehlteScheiternZuerst: false, haltenBis: new Map() };

const leseRumpf = async (anfrage) => {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
};

const json = (antwort, status, rumpf) => {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(rumpf));
};

const leitungAus = (pfad) => decodeURIComponent(pfad.split("/")[3]);

function antwortenFuer(leitung) {
  if (!telnyx.antworten.has(leitung) && telnyx.gewaehlteScheiternZuerst && telnyx.gewaehlt.includes(leitung))
    telnyx.antworten.set(leitung, [...ERST_SCHEITERN_DANN_SCHON_BEENDET]);
  return telnyx.antworten.get(leitung);
}

async function beantworteAuflegen(antwort, pfad) {
  const leitung = leitungAus(pfad);
  telnyx.auflegen.push(leitung);
  const gehalten = telnyx.haltenBis.get(leitung);
  telnyx.haltenBis.delete(leitung);
  if (gehalten) await gehalten.freigegeben;
  const folge = antwortenFuer(leitung) ?? [];
  const naechste = folge.length > 1 ? folge.shift() : folge[0];
  if (!naechste) return json(antwort, HTTP_OK, { data: { result: "ok" } });
  return json(antwort, naechste.status, { errors: [{ code: naechste.code, title: "Fehler" }] });
}

function beantworteWahl(antwort, rumpf) {
  const leitung = `cc_${JSON.parse(rumpf).command_id}`;
  telnyx.gewaehlt.push(leitung);
  return json(antwort, HTTP_OK, { data: { call_control_id: leitung } });
}

async function beantworte(anfrage, antwort) {
  const rumpf = await leseRumpf(anfrage);
  telnyx.anfragen.push(anfrage.url);
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anfrage.url === WAHL_PFAD) return beantworteWahl(antwort, rumpf);
  if (anfrage.url.endsWith("/actions/hangup")) return beantworteAuflegen(antwort, anfrage.url);
  if (anfrage.url.includes(TEXML_ANRUF)) telnyx.texml.push(anfrage.url);
  return json(antwort, HTTP_OK, { data: { result: "ok" } });
}

before(async () => {
  umgebung.attrappe = await starteAttrappe(beantworte);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...elInboundInitSpawnEnv("agent_9010_ende"),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: "cc_app_9010_ende",
    ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
    ELEVENLABS_API_BASE: umgebung.attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_9010_ende",
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: umgebung.attrappe.url,
    TELNYX_API_KEY: TELNYX_AUFLEGEN_SCHLUESSEL,
    TELNYX_CONNECTION_ID: "conn_9010_ende",
    TELNYX_ACCOUNT_SID: "acct_9010_ende",
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: umgebung.signer.publicKeyBase64,
    PUBLIC_URL: "https://agent.test",
    FRISTEN_TAKT_MS: String(TAKT_MS),
    AUFLEGEN_ERNEUT_MS: String(ERNEUT_MS),
  };
  const seed = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME },
      { id: KUNDE_OHNE_MINUTEN, status: "active", idpSubject: "sub-9010-ohne-minuten", ownerName: "Kunde ohne Minuten", kycLevel: "card", stripePlanSlug: "starter" },
    ],
    calls: [ABBRUCH, NUR_TEXML, MIT_LEITUNG_UND_SID, OHNE_KENNUNG],
  });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const auflegeBefehle = (leitung) => telnyx.auflegen.filter((eintrag) => eintrag === leitung).length;
const texmlBefehle = (sid) => telnyx.texml.filter((pfad) => pfad.includes(`${TEXML_ANRUF}${sid}`)).length;

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

async function warteHoechstens(ms, bedingung) {
  const signal = AbortSignal.timeout(ms);
  await umgebung.srv.warteBis({ signal }, bedingung, [umgebung.attrappe.ereignisse]).catch((fehler) => {
    if (!signal.aborted) throw fehler;
  });
}

async function befehleSpaetestens(leitung, anzahl, ms = ZWEITER_BEFEHL_SPAETESTENS_MS) {
  await warteHoechstens(ms, () => auflegeBefehle(leitung) >= anzahl);
  return auflegeBefehle(leitung);
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, provider, cost_profile,
    started_at, answered_at, max_duration_s, call_control_id)
  VALUES ($1, $2, $3, 'outbound', 'active', 'telnyx', $4, $5, $5, $6, $7)`;

function halteErstenBefehl(leitung) {
  let freigeben;
  const freigegeben = new Promise((weiter) => {
    freigeben = weiter;
  });
  telnyx.haltenBis.set(leitung, { freigegeben });
  return freigeben;
}

async function laufenderAnruf({ id, tenantId, seitSekunden, hoechstdauerS, leitung }) {
  telnyx.antworten.set(leitung, [...ERST_SCHEITERN_DANN_SCHON_BEENDET]);
  const gibErstenBefehlFrei = halteErstenBefehl(leitung);
  await umgebung.srv.sql(LAUFENDER_ANRUF_SQL, [id, tenantId, `token-${id}`, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, isoVor(seitSekunden), hoechstdauerS, leitung]);
  return gibErstenBefehlFrei;
}

const ENDE_SQL = `SELECT c.status, c.failure_reason, c.ended_at, c.billed_at,
    (SELECT COALESCE(sum(quantity), 0)::int FROM usage_event u WHERE u.call_id = c.id) AS gebuchte_minuten
  FROM call c WHERE c.id = $1`;

async function anrufende(callId) {
  const {
    rows: [zeile],
  } = await umgebung.srv.sql(ENDE_SQL, [callId]);
  return { status: zeile.status, grund: zeile.failure_reason, ende: zeile.ended_at && new Date(zeile.ended_at).toISOString(), abgerechnet: zeile.billed_at && new Date(zeile.billed_at).toISOString(), minuten: zeile.gebuchte_minuten };
}

async function endetUndLegtErneutAuf(t, { callId, leitung, gibErstenBefehlFrei }) {
  try {
    await umgebung.srv.warteBis(t, () => auflegeBefehle(leitung) >= 1);
    const waehrendDesErstenBefehls = await anrufende(callId);
    assert.notEqual(waehrendDesErstenBefehls.status, "active", "der Anruf steht auf beendet, solange der erste Auflegebefehl noch unbeantwortet ist");
    assert.notEqual(waehrendDesErstenBefehls.ende, null, "das Ende ist geschrieben, bevor Telnyx den ersten Auflegebefehl beantwortet");
  } finally {
    gibErstenBefehlFrei();
  }
  const beendet = await umgebung.srv.warteBis(t, async () => {
    const ende = await anrufende(callId);
    return ende.abgerechnet && ende;
  });

  assert.equal(await befehleSpaetestens(leitung, 2), 2, "nach dem gescheiterten ersten Auflegebefehl geht ohne Ereignis von aussen ein zweiter hinaus");
  await verstrichen(STILLE_MS);
  const spaeter = await anrufende(callId);
  assert.deepEqual(spaeter, beendet, "Ende, Status und gebuchte Minuten bleiben, wie sie beim Beenden geschrieben wurden; die Versuche danach kosten den Kunden nichts");
  assert.equal(auflegeBefehle(leitung), 2, "nach 90018 auf den zweiten Befehl folgt kein dritter");
  return beendet;
}

test("9010 H2 K1: endet ein Gespraech wegen aufgebrauchter Minuten und scheitert das erste Auflegen mit 500, steht der Anruf sofort auf beendet, und die Leitung wird ohne Ereignis von aussen erneut aufgelegt", GRENZE, async (t) => {
  const callId = "call_9010_minuten";
  const leitung = "cc_9010_minuten";
  const gibErstenBefehlFrei = await laufenderAnruf({ id: callId, tenantId: KUNDE_OHNE_MINUTEN, seitSekunden: LAEUFT_SEIT_S, hoechstdauerS: LANGE_HOECHSTDAUER_S, leitung });

  const beendet = await endetUndLegtErneutAuf(t, { callId, leitung, gibErstenBefehlFrei });
  assert.equal(beendet.grund, ENDGRUND_MINUTEN_AUFGEBRAUCHT, "der Anruf endet, weil die Minuten aufgebraucht sind");
});

test("9010 H2 K1: endet ein Gespraech wegen der Hoechstdauer und scheitert das erste Auflegen mit 500, steht der Anruf sofort auf beendet, und die Leitung wird ohne Ereignis von aussen erneut aufgelegt", GRENZE, async (t) => {
  const callId = "call_9010_hoechstdauer";
  const leitung = "cc_9010_hoechstdauer";
  const gibErstenBefehlFrei = await laufenderAnruf({ id: callId, tenantId: BOOTSTRAP_TENANT_ID, seitSekunden: HOECHSTDAUER_S - HOECHSTDAUER_ERREICHT_IN_S, hoechstdauerS: HOECHSTDAUER_S, leitung });

  const beendet = await endetUndLegtErneutAuf(t, { callId, leitung, gibErstenBefehlFrei });
  assert.notEqual(beendet.grund, ENDGRUND_MINUTEN_AUFGEBRAUCHT, "der Anruf des Betreibers endet an der Hoechstdauer, nicht an den Minuten");
});

test("9010 H2 K2: bricht cancel_call einen laufenden Anruf ab und scheitert das erste Auflegen beider Leitungen, antwortet die Route sofort, und fuer beide Leitungen folgt ein zweiter Befehl", GRENZE, async () => {
  telnyx.antworten.set(ABBRUCH.callControlId, [...ERST_SCHEITERN_DANN_SCHON_BEENDET]);
  telnyx.antworten.set(ABBRUCH.elCallControlId, [...ERST_SCHEITERN_DANN_SCHON_BEENDET]);

  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${ABBRUCH.id}/cancel`, { method: "POST" });
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await antwort.json(), { status: "cancelled" });
  assert.deepEqual(
    [auflegeBefehle(ABBRUCH.callControlId), auflegeBefehle(ABBRUCH.elCallControlId)],
    [1, 1],
    "die Route antwortet nach dem ersten Versuch und wartet nicht auf Wiederholungen",
  );
  assert.equal((await anrufende(ABBRUCH.id)).status, "cancelled");

  assert.equal(await befehleSpaetestens(ABBRUCH.callControlId, 2), 2, "die Leitung zum Angerufenen wird nach dem Abbruch ein zweites Mal aufgelegt");
  assert.equal(await befehleSpaetestens(ABBRUCH.elCallControlId, 2), 2, "die Leitung zu ElevenLabs wird nach dem Abbruch ein zweites Mal aufgelegt");
});

const KENNUNG_ABGELEHNT_SQL = [
  `CREATE FUNCTION kennung_9010_abgelehnt() RETURNS trigger AS $$ BEGIN
    RAISE EXCEPTION 'kennung abgelehnt'; END $$ LANGUAGE plpgsql`,
  `CREATE TRIGGER kennung_9010_abgelehnt BEFORE UPDATE ON call FOR EACH ROW
    WHEN (NEW.call_control_id IS DISTINCT FROM OLD.call_control_id) EXECUTE FUNCTION kennung_9010_abgelehnt()`,
];
const KENNUNG_WIEDER_ERLAUBT_SQL = ["DROP TRIGGER kennung_9010_abgelehnt ON call", "DROP FUNCTION kennung_9010_abgelehnt()"];

async function fuehreAus(anweisungen) {
  for (const anweisung of anweisungen) await umgebung.srv.sql(anweisung);
}

async function anrufStarten(to) {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  return abrufMitFrist(
    `${umgebung.srv.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
    },
    { wartezeitMs: WAHLFRIST_MS },
  );
}

test("9010 H2 K3: scheitert der Anrufstart, nachdem die Leitung schon gewaehlt war, und scheitert das Auflegen mit 500, wird die Leitung ohne Ereignis von aussen erneut aufgelegt", GRENZE, async () => {
  const vorher = telnyx.gewaehlt.length;
  await fuehreAus(KENNUNG_ABGELEHNT_SQL);
  telnyx.gewaehlteScheiternZuerst = true;
  try {
    await anrufStarten("+4915112389020");
  } finally {
    await fuehreAus(KENNUNG_WIEDER_ERLAUBT_SQL);
  }
  const [leitung] = telnyx.gewaehlt.slice(vorher);
  assert.ok(leitung, "Vorbedingung: die Leitung zum Angerufenen wurde gewaehlt");
  await warteHoechstens(ZWEITER_BEFEHL_SPAETESTENS_MS, () => auflegeBefehle(leitung) >= 1);
  assert.ok(auflegeBefehle(leitung) >= 1, "Vorbedingung: Hermes legt die gewaehlte Leitung nach dem Startfehler auf");

  assert.equal(await befehleSpaetestens(leitung, 2), 2, "nach dem gescheiterten ersten Auflegebefehl geht ohne Ereignis von aussen ein zweiter hinaus");
});

test("9010 H2 K4: wird ein Anruf beendet, der nur eine TeXML-Sid hat, geht genau ein endCall hinaus und kein Auflegebefehl ueber die Anrufsteuerung", GRENZE, async () => {
  await brichAb(NUR_TEXML);

  await verstrichen(STILLE_MS);
  assert.equal(texmlBefehle(NUR_TEXML.twilioSid), 1, "der Anruf wird genau einmal ueber die TeXML-Schnittstelle beendet");
  assert.equal(auflegeBefehle(NUR_TEXML.twilioSid), 0, "die TeXML-Sid geht nie als Leitung an die Anrufsteuerung");
});

async function brichAb(call) {
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${call.id}/cancel`, { method: "POST" });
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).status, "cancelled");
}

test("9010 H2: hat ein Anruf eine Leitung der Anrufsteuerung und eine TeXML-Sid, wird nur die Leitung aufgelegt, nie ueber die TeXML-Schnittstelle", GRENZE, async () => {
  telnyx.antworten.set(MIT_LEITUNG_UND_SID.callControlId, [SCHON_BEENDET]);
  await brichAb(MIT_LEITUNG_UND_SID);

  await verstrichen(STILLE_MS);
  assert.equal(auflegeBefehle(MIT_LEITUNG_UND_SID.callControlId), 1, "die Leitung wird ueber die Anrufsteuerung aufgelegt");
  assert.equal(texmlBefehle(MIT_LEITUNG_UND_SID.twilioSid), 0, "die TeXML-Sid wird nicht benutzt, wenn es eine Leitung gibt");
});

test("9010 H2: hat ein Anruf weder Leitung noch Sid, geht beim Abbruch kein Befehl an Telnyx", GRENZE, async () => {
  const vorher = telnyx.anfragen.length;
  await brichAb(OHNE_KENNUNG);

  await verstrichen(STILLE_MS);
  assert.deepEqual(telnyx.anfragen.slice(vorher).filter((pfad) => pfad.endsWith("/actions/hangup") || pfad.includes(TEXML_ANRUF)), [], "ohne Kennung gibt es nichts aufzulegen");
  assert.equal((await anrufende(OHNE_KENNUNG.id)).status, "cancelled");
});
