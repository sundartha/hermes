import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrStellen, uhrVorstellen } from "../helpers/test-uhr.js";
import { nowSeconds, seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { wiederholeFristenBis } from "./fristen-wiederholen.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptAbgeschlossen } from "./transkript-protokoll.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HOECHSTDAUER_S = 3600;
const GESPRAECH_S = 60;
const ERSTER_ABRUF_NACH_MS = 60_000;
const AUFGELEGT_S = nowSeconds();
const AUFGELEGT_MS = AUFGELEGT_S * 1000;
const ABGEHOBEN = isoVor(GESPRAECH_S, AUFGELEGT_MS);
const ABSENDER = "+4930123456";
const BEGRUESSUNG = "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel.";
const AGENT_ZEILE = { role: "agent", message: BEGRUESSUNG, time_in_call_secs: 3 };
const ANRUFER_ZEILE = { role: "user", message: "Hallo", time_in_call_secs: 1 };
const METADATEN = {
  start_time_unix_secs: AUFGELEGT_S - GESPRAECH_S,
  call_duration_secs: GESPRAECH_S,
  cost_fiat: 0.12,
  phone_call: { direction: "inbound", call_id: "sip_unvollstaendig", agent_number: ABSENDER },
};

const FAELLE = [
  { name: "das Transkript fehlt", id: "ohne_transkript", transcript: undefined, metadata: METADATEN, saetze: [], absender: ABSENDER, betragMikroUsd: 120_000 },
  { name: "die Metadaten fehlen", id: "ohne_metadaten", transcript: [AGENT_ZEILE], metadata: null, saetze: [BEGRUESSUNG], absender: null, betragMikroUsd: null },
  {
    name: "die Redezeit ist keine Zahl",
    id: "ohne_redezeit",
    transcript: [{ ...AGENT_ZEILE, time_in_call_secs: null }],
    metadata: METADATEN,
    saetze: [BEGRUESSUNG],
    absender: ABSENDER,
    betragMikroUsd: 120_000,
  },
  {
    name: "der Gesprächsstart fehlt",
    id: "ohne_start",
    transcript: [AGENT_ZEILE],
    metadata: { ...METADATEN, start_time_unix_secs: null },
    saetze: [BEGRUESSUNG],
    absender: ABSENDER,
    betragMikroUsd: 120_000,
  },
  {
    name: "ein Eintrag des Transkripts ist leer",
    id: "leerer_eintrag",
    transcript: [null, AGENT_ZEILE],
    metadata: METADATEN,
    saetze: [BEGRUESSUNG],
    absender: ABSENDER,
    betragMikroUsd: 120_000,
  },
  {
    name: "der Agent hat keinen Text",
    id: "agent_ohne_text",
    transcript: [ANRUFER_ZEILE, { ...AGENT_ZEILE, message: "" }],
    metadata: METADATEN,
    saetze: [ANRUFER_ZEILE.message],
    absender: ABSENDER,
    betragMikroUsd: 120_000,
  },
];

const callIdVon = ({ id }) => `call_${id}`;
const gespraechVon = ({ id }) => `conv_${id}`;

const verbundenerAnruf = (fall) =>
  seedCall({
    id: callIdVon(fall),
    provider: "telnyx",
    twilioSid: `v3:${fall.id}`,
    maxDurationS: HOECHSTDAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    startedAt: ABGEHOBEN,
    answeredAt: ABGEHOBEN,
    elevenlabsConversationId: gespraechVon(fall),
    elBoundAt: ABGEHOBEN,
  });

const ergebnisVon = (fall) => ({
  conversation_id: gespraechVon(fall),
  status: "done",
  transcript: fall.transcript,
  analysis: { call_successful: "success", transcript_summary: "Termin vereinbart.", data_collection_results: {} },
  metadata: fall.metadata,
});

const beendeteGespraeche = new Set();

function beantworteGespraech(anfrage, antwort) {
  const fall = FAELLE.find((eintrag) => beendeteGespraeche.has(eintrag.id) && anfrage.url.endsWith(`/conversations/${gespraechVon(eintrag)}`));
  anfrage.resume();
  antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
  antwort.end(JSON.stringify(fall ? ergebnisVon(fall) : CONVERSATION_IN_PROGRESS));
}

const umgebung = {};

before(async () => {
  umgebung.elevenlabs = await starteAttrappe(beantworteGespraech);
  umgebung.telnyx = await startTelnyxProvisioningMock();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_API_BASE: umgebung.elevenlabs.url,
      ELEVENLABS_API_KEY: "test-key",
      TELNYX_API_BASE: umgebung.telnyx.url,
      TELNYX_API_KEY: "KEYtest-unvollstaendig",
      TELNYX_ACCOUNT_SID: "acct_unvollstaendig",
    },
    seed: seedState({ settings: { allowSummaries: false }, calls: FAELLE.map(verbundenerAnruf) }),
  });
  await umgebung.srv.hintergrund.anhalten();
  await uhrStellen(umgebung.srv, new Date(AUFGELEGT_MS).toISOString());
  await protokolliereTranskript(umgebung.srv.sql);
});

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.telnyx?.close();
  await umgebung.elevenlabs?.close();
});

const telnyxMeldetEnde = (callId) =>
  abrufMitFrist(`${umgebung.srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });

const abgerechneterAnrufMitErgebnis = (callId) => async () => {
  if (!(await transkriptAbgeschlossen(umgebung.srv.sql, callId))) return null;
  const { calls } = await umgebung.srv.leseSpeicher();
  const anruf = calls.find(({ id }) => id === callId);
  return anruf?.billedAt ? anruf : null;
};

async function betragVonElevenLabs(callId) {
  const { rows } = await umgebung.srv.sql("SELECT elevenlabs_mikro_usd::float8 AS betrag FROM anruf_kosten_gesamt WHERE call_id = $1", [callId]);
  return rows[0].betrag;
}

for (const fall of FAELLE) {
  test(`Ergebnis von ElevenLabs unvollständig, ${fall.name}: der Anruf wird beendet und abgerechnet, alles Gelieferte steht am Anruf`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const callId = callIdVon(fall);
    beendeteGespraeche.add(fall.id);
    assert.equal((await telnyxMeldetEnde(callId)).status, HTTP_OK);

    await uhrVorstellen(umgebung.srv, ERSTER_ABRUF_NACH_MS - 1);
    await umgebung.srv.hintergrund.starte("fristen");
    await umgebung.srv.hintergrund.abwarten();
    assert.equal(await transkriptAbgeschlossen(umgebung.srv.sql, callId), false, "vor der ersten Abfrage, eine Minute nach dem Auflegen, ist das Ergebnis noch offen");

    await uhrVorstellen(umgebung.srv, 1);
    const anruf = await wiederholeFristenBis(t, umgebung.srv, {
      was: `Hermes holt das Ergebnis von ${callId} eine Minute nach dem Auflegen und rechnet den Anruf ab`,
      bedingung: abgerechneterAnrufMitErgebnis(callId),
    });

    assert.equal(anruf.status, "completed");
    const zeilen = await geschriebeneZeilen(umgebung.srv.sql, callId);
    assert.deepEqual(zeilen.map(({ text }) => text), fall.saetze, "das Transkript enthält genau die gelieferten Sätze");
    assert.equal(await betragVonElevenLabs(callId), fall.betragMikroUsd, "der von ElevenLabs gemeldete Betrag steht am Anruf");
    assert.equal(anruf.fromActualE164 ?? null, fall.absender, "der von ElevenLabs gemeldete Absender steht am Anruf");
  });
}
