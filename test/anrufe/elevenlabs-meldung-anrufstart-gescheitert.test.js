import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS, ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { ENDE_SQL, gespraechVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const PFAD = "/webhooks/elevenlabs/meldungen";
const RUHIGER_TAKT_MS = 600_000;
const ANGERUFENE_NUMMER = "+4915799988877";
const ANRUFENDE_NUMMER = "+4930555444333";
const SIP_FEHLERTEXT = "INVITE failed: sip status: 486: Busy Here geheimer-fehlertext";
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, 'infinity')`;
const PLAETZE_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE call_id = $1";

const waehlend = (id) =>
  seedCall({
    id,
    provider: "telnyx",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    elevenlabsConversationId: gespraechVon(id),
  });
const mitLeitungskennung = (id) => ({ ...waehlend(id), callControlId: `cc_${id}` });
const eingehend = (id) => ({
  ...waehlend(id),
  direction: "inbound",
  costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
  twilioSid: `v3:${id}`,
});

const BESETZT = "call_meldung_besetzt";
const OHNE_LEITUNG_FREI = "call_meldung_ausgelastet";
const OHNE_SIP = "call_meldung_ohne_sip";
const BEI_TELNYX = "call_meldung_mit_leitungskennung";
const EINGEHEND = "call_meldung_eingehend";
const FALSCH_SIGNIERT = "call_meldung_falsch_signiert";
const UNSIGNIERT = "call_meldung_unsigniert";
const VERALTET = "call_meldung_veraltet";
const VERSPAETET = "call_meldung_verspaetet";
const ZWEIMAL = "call_meldung_zweimal";
const UNBETEILIGT = "call_meldung_unbeteiligt";
const ANDERER_TYP = "call_meldung_anderer_typ";
const OHNE_GESPRAECH = "call_meldung_ohne_gespraech";
const NICHT_LESBAR = "call_meldung_nicht_lesbar";
const NICHT_SPEICHERBAR = "call_meldung_nicht_speicherbar";
const PROTOKOLL = "call_meldung_protokoll";
const OHNE_GEHEIMNIS = "call_meldung_ohne_geheimnis";

const umgebung = {};

const starteHermes = ({ kennung, anrufe, zusatz }) =>
  starteHermesAufPglite({
    env: {
      ...nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: makeTelnyxSigner(), kennung, taktMs: RUHIGER_TAKT_MS }),
      SKIP_TWILIO_SIGNATURE_CHECK: "true",
      ...zusatz,
    },
    seed: seedState({ calls: anrufe }),
  });

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs({
    gespraech: (_stand, kennung) => ({ ...CONVERSATION_IN_PROGRESS, conversation_id: kennung }),
  });
  umgebung.srv = await starteHermes({
    kennung: "meldungen",
    zusatz: { ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS },
    anrufe: [
      ...[BESETZT, OHNE_LEITUNG_FREI, OHNE_SIP, FALSCH_SIGNIERT, UNSIGNIERT, VERALTET, VERSPAETET, ZWEIMAL].map(waehlend),
      ...[UNBETEILIGT, ANDERER_TYP, OHNE_GESPRAECH, NICHT_LESBAR, NICHT_SPEICHERBAR, PROTOKOLL].map(waehlend),
      mitLeitungskennung(BEI_TELNYX),
      eingehend(EINGEHEND),
    ],
  });
}, START);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const startGescheitert = (callId, { failure_reason = "busy", sip_status_code = 486, error_reason = SIP_FEHLERTEXT } = {}) => ({
  type: "call_initiation_failure",
  event_timestamp: nowSeconds(),
  data: {
    agent_id: "agent_meldungen",
    conversation_id: gespraechVon(callId),
    failure_reason,
    metadata: {
      type: "sip",
      body: {
        from_number: ANRUFENDE_NUMMER,
        to_number: ANGERUFENE_NUMMER,
        sip_status_code,
        error_reason,
        call_sid: "sip-kennung-aus-der-meldung",
        call_direction: "outbound",
      },
    },
  },
});

function signaturkopf(rohtext, { geheimnis = ELEVENLABS_MELDUNGEN_GEHEIMNIS, alterS = 0 } = {}) {
  const zeit = nowSeconds() - alterS;
  return `t=${zeit},v0=${crypto.createHmac("sha256", geheimnis).update(`${zeit}.${rohtext}`).digest("hex")}`;
}

async function sende(srv, rohtext, kopf) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(kopf && { "elevenlabs-signature": kopf }) },
    body: rohtext,
  });
  const koerper = await antwort.text();
  await srv.hintergrund.abwarten();
  return { status: antwort.status, koerper };
}

function melde(meldung, signatur) {
  const rohtext = JSON.stringify(meldung);
  return sende(umgebung.srv, rohtext, signaturkopf(rohtext, signatur));
}

async function ausApi(srv, pfad) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`);
  assert.equal(antwort.status, 200, `GET ${pfad}`);
  return antwort.json();
}

async function kundeSieht(callId, srv = umgebung.srv) {
  const { status, failureReason } = await ausApi(srv, `/api/calls/${callId}`);
  const { notifications } = await ausApi(srv, "/api/state");
  return {
    status,
    grund: failureReason ?? null,
    benachrichtigungen: notifications.filter((eine) => eine.callId === callId).length,
  };
}

const LAEUFT = { status: "active", grund: null, benachrichtigungen: 0 };
const ENDET_BESETZT = { status: "failed", grund: "busy", benachrichtigungen: 1 };

async function ausDatenbank(sql, callId) {
  const { rows } = await umgebung.srv.sql(sql, [callId]);
  return rows[0];
}

const plaetze = async (callId) => (await ausDatenbank(PLAETZE_SQL, callId)).anzahl;

test("ElevenLabs meldet „besetzt“: Der Anruf endet sofort, der Kunde bekommt eine Benachrichtigung mit dem Grund, der Leitungsplatz ist frei und keine Minute ist gebucht", GRENZE, async () => {
  await umgebung.srv.sql(PLATZ_SQL, [BESETZT, seedCall().tenantId]);
  assert.equal(await plaetze(BESETZT), 1, "Vorbedingung: der Anruf belegt einen Leitungsplatz");

  assert.equal((await melde(startGescheitert(BESETZT))).status, 200);

  assert.deepEqual(await kundeSieht(BESETZT), ENDET_BESETZT);
  const { notifications } = await ausApi(umgebung.srv, "/api/state");
  assert.match(notifications.find((eine) => eine.callId === BESETZT).body, /die Leitung war besetzt/);
  assert.equal(await plaetze(BESETZT), 0, "belegte Leitungsplätze nach dem Ende");
  assert.equal((await ausDatenbank(ENDE_SQL, BESETZT)).minuten, 0, "gebuchte Minuten");
});

test("ElevenLabs meldet SIP 403 mit erreichter Kanalgrenze: Der Anruf endet mit dem Grund „ausgelastet“ samt SIP-Code", GRENZE, async () => {
  const meldung = startGescheitert(OHNE_LEITUNG_FREI, { failure_reason: "unknown", sip_status_code: 403, error_reason: "Outbound channel limit exceeded" });

  assert.equal((await melde(meldung)).status, 200);

  assert.deepEqual(await kundeSieht(OHNE_LEITUNG_FREI), { status: "failed", grund: "at-capacity:invite-403", benachrichtigungen: 1 });
});

test("ElevenLabs meldet einen gescheiterten Start ohne SIP-Angaben: Der Anruf endet trotzdem sofort, mit dem allgemeinen Grund", GRENZE, async () => {
  const meldung = { type: "call_initiation_failure", data: { conversation_id: gespraechVon(OHNE_SIP), failure_reason: "unknown" } };

  assert.equal((await melde(meldung)).status, 200);

  assert.deepEqual(await kundeSieht(OHNE_SIP), { status: "failed", grund: "failed", benachrichtigungen: 1 });
});

test("Hat der Anruf schon eine Leitungskennung von Telnyx, läuft er trotz der Meldung von ElevenLabs weiter", GRENZE, async () => {
  assert.equal((await melde(startGescheitert(BEI_TELNYX))).status, 200);

  assert.deepEqual(await kundeSieht(BEI_TELNYX), LAEUFT);
});

test("Ein eingehender Anruf läuft trotz einer Meldung über einen gescheiterten Start weiter", GRENZE, async () => {
  assert.equal((await melde(startGescheitert(EINGEHEND))).status, 200);

  assert.deepEqual(await kundeSieht(EINGEHEND), LAEUFT);
});

const ABGELEHNTE_SIGNATUREN = [
  { fall: "falscher Signatur", callId: FALSCH_SIGNIERT, kopf: (rohtext) => signaturkopf(rohtext, { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS }) },
  { fall: "fehlender Signatur", callId: UNSIGNIERT, kopf: () => undefined },
  { fall: "einer mehr als 1.800 Sekunden alten Signatur", callId: VERALTET, kopf: (rohtext) => signaturkopf(rohtext, { alterS: 1_801 }) },
];

for (const { fall, callId, kopf } of ABGELEHNTE_SIGNATUREN)
  test(`Eine Meldung mit ${fall} wird mit 403 abgelehnt, auch bei SKIP_TWILIO_SIGNATURE_CHECK=true, und der Anruf läuft weiter`, GRENZE, async () => {
    const rohtext = JSON.stringify(startGescheitert(callId));

    assert.equal((await sende(umgebung.srv, rohtext, kopf(rohtext))).status, 403);

    assert.deepEqual(await kundeSieht(callId), LAEUFT);
  });

test("Eine Meldung, die erst 29 Minuten nach dem Signieren ankommt, beendet den Anruf noch", GRENZE, async () => {
  assert.equal((await melde(startGescheitert(VERSPAETET), { alterS: 1_740 })).status, 200);

  assert.deepEqual(await kundeSieht(VERSPAETET), ENDET_BESETZT);
});

test("Ohne ELEVENLABS_WEBHOOK_SECRET startet Hermes, lehnt jede Meldung wie eine falsch signierte ab, und der Anruf läuft weiter", START, async (t) => {
  const srv = await starteHermes({ kennung: "ohne_geheimnis", anrufe: [waehlend(OHNE_GEHEIMNIS)], zusatz: { ELEVENLABS_WEBHOOK_SECRET: "" } });
  t.after(() => srv.stop());
  const rohtext = JSON.stringify(startGescheitert(OHNE_GEHEIMNIS));

  const falschSigniert = await sende(umgebung.srv, rohtext, signaturkopf(rohtext, { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS }));
  const signiert = await sende(srv, rohtext, signaturkopf(rohtext));
  const mitLeeremGeheimnis = await sende(srv, rohtext, signaturkopf(rohtext, { geheimnis: "" }));

  assert.equal(signiert.status, 403);
  assert.deepEqual(signiert, falschSigniert);
  assert.deepEqual(mitLeeremGeheimnis, falschSigniert);
  assert.deepEqual(await kundeSieht(OHNE_GEHEIMNIS, srv), LAEUFT);
});

test("Kommt dieselbe Meldung zweimal, bekommt ElevenLabs beide Male 200, der Anruf endet einmal und der Kunde bekommt eine Benachrichtigung", GRENZE, async () => {
  const meldung = startGescheitert(ZWEIMAL);

  assert.equal((await melde(meldung)).status, 200);
  const nachDerErsten = await ausApi(umgebung.srv, `/api/calls/${ZWEIMAL}`);
  assert.equal((await melde(meldung)).status, 200);

  assert.deepEqual(await kundeSieht(ZWEIMAL), ENDET_BESETZT);
  assert.equal((await ausApi(umgebung.srv, `/api/calls/${ZWEIMAL}`)).endedAt, nachDerErsten.endedAt);
});

const OHNE_WIRKUNG = [
  { fall: "zu einem unbekannten Gespräch", callId: UNBETEILIGT, meldung: () => startGescheitert("call_gibt_es_nicht") },
  { fall: "eines anderen Typs", callId: ANDERER_TYP, meldung: () => ({ ...startGescheitert(ANDERER_TYP), type: "post_call_transcription" }) },
  { fall: "ohne conversation_id", callId: OHNE_GESPRAECH, meldung: () => ({ type: "call_initiation_failure", data: { failure_reason: "busy" } }) },
];

for (const { fall, callId, meldung } of OHNE_WIRKUNG)
  test(`Eine gültig signierte Meldung ${fall} bekommt 200, und der laufende Anruf läuft weiter`, GRENZE, async () => {
    assert.equal((await melde(meldung())).status, 200);

    assert.deepEqual(await kundeSieht(callId), LAEUFT);
  });

const DATENBANKAUSFAELLE = [
  { fall: "der Anruf nicht lesbar", callId: NICHT_LESBAR, stoerung: lesenDesAnrufs(NICHT_LESBAR) },
  { fall: "das Ende nicht speicherbar", callId: NICHT_SPEICHERBAR, stoerung: speichernDesEndes(NICHT_SPEICHERBAR) },
];

for (const { fall, callId, stoerung } of DATENBANKAUSFAELLE)
  test(`Ist ${fall}, bekommt ElevenLabs 503, und die wiederholte Meldung beendet den Anruf einmal`, GRENZE, async (t) => {
    const ausfall = await stoereDatenbank(t, umgebung.srv.sql, stoerung);
    assert.equal((await melde(startGescheitert(callId))).status, 503);
    await ausfall.beheben();
    assert.deepEqual(await kundeSieht(callId), LAEUFT);

    assert.equal((await melde(startGescheitert(callId))).status, 200);

    assert.deepEqual(await kundeSieht(callId), ENDET_BESETZT);
  });

test("Weder eine angenommene noch eine abgelehnte Meldung schreibt Rufnummern, Fehlertext oder SIP-Kennung ins Protokoll", GRENZE, async () => {
  const meldung = startGescheitert(PROTOKOLL);

  assert.equal((await melde(meldung, { geheimnis: ELEVENLABS_MELDUNGEN_FALSCHES_GEHEIMNIS })).status, 403);
  assert.equal((await melde(meldung)).status, 200);

  const protokoll = umgebung.srv.stdout;
  const vertraulich = [ANGERUFENE_NUMMER, ANRUFENDE_NUMMER, "geheimer-fehlertext", "sip-kennung-aus-der-meldung"];
  assert.deepEqual(vertraulich.filter((inhalt) => protokoll.includes(inhalt)), []);
});
