import assert from "node:assert/strict";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { beinLegtAuf, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";
import { anrufErreicht, anrufVonKundeErreicht } from "./anrufzeile-testdatenbank.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { calleeVon, elVon, meldePfad, makeTelnyxSigner, vorspannUmgebung } from "./el-bein-attrappe.js";
import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";

const HTTP_OK = 200;
const AUFTRAG = "Tisch fuer zwei reservieren (Ende-Regeln)";
const EL_PLAETZE_NUTZBAR = 4;
const GESPRAECH_LAEUFT = Object.freeze({
  methode: "GET",
  pfad: "/v1/convai/conversations/{conversation_id}",
  status: HTTP_OK,
  inhalt: JSON.stringify(CONVERSATION_IN_PROGRESS),
  anzahl: "alle",
});
const AGENT_KENNUNG = "le";
const ZEITGRENZE_MS = 120_000;

const kundeVon = (index) => `t_le_${index}`;
const absenderVon = (index) => `+1202555${String(2000 + index).padStart(4, "0")}`;
const zielVon = (nummer) => `+1202555${String(5000 + nummer).padStart(4, "0")}`;

function seedKunden(anzahl) {
  const indizes = Array.from({ length: anzahl }, (_, index) => index);
  return seedState({
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...kontingentSaat(),
    })),
    numbers: indizes.map((index) => ({
      id: `num_le_${index}`,
      e164: absenderVon(index),
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_le_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
}

async function rufeAn(srv, index, ziel) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) },
    body: JSON.stringify({ to: ziel, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });
  return { status: res.status, body: await res.json() };
}

async function startePlaetze(srv, anzahl, kundeJeAnruf) {
  for (let nummer = 1; nummer <= anzahl; nummer += 1) {
    const antwort = await rufeAn(srv, kundeJeAnruf(nummer), zielVon(nummer));
    assert.equal(antwort.status, HTTP_OK, `Anruf ${nummer} muss angenommen werden`);
  }
}

let ereignisZaehler = 0;
async function meldeBein(srv, callId, { typ, bein = calleeVon(callId), status }) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const antwort = await abrufMitFrist(`${srv.localUrl}${meldePfad(callId, bein)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: { id: `evt-ende-${(ereignisZaehler += 1)}`, event_type: typ, payload } }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

test("Ende: ein aufgelegtes Gespraech gibt den Platz frei, sobald beide Leitungen weg sind, ein noch laufendes behaelt seinen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const nachbau = await starteNachbau(t);
  await nachbau.bestelle(GESPRAECH_LAEUFT);
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannUmgebung({ attrappe: nachbau, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: AGENT_KENNUNG }),
      ...vorspannMandantenUmgebung(Array.from({ length: EL_PLAETZE_NUTZBAR + 1 }, (_, index) => kundeVon(index))),
      ELEVENLABS_API_KEY: nachbau.umgebungFuerHermes.ELEVENLABS_API_KEY,
      TELNYX_API_KEY: nachbau.umgebungFuerHermes.TELNYX_API_KEY,
      ELEVENLABS_RESULT_POLL_MS: "100",
      SKIP_TWILIO_SIGNATURE_CHECK: "true",
    },
    seed: seedKunden(EL_PLAETZE_NUTZBAR + 1),
  });
  const warten = { t, srv };
  try {
    await startePlaetze(srv, EL_PLAETZE_NUTZBAR, (nummer) => nummer - 1);
    const wartende = [];
    const rufeWeiterenAn = async (ziel) => {
      const antwort = await rufeAn(srv, EL_PLAETZE_NUTZBAR, ziel);
      assert.equal(antwort.status, HTTP_OK);
      assert.equal(antwort.body.status, "dialing");
      wartende.push(antwort.body.callId);
    };
    const gewaehlteWartende = async () => {
      const { calls } = await srv.leseSpeicher();
      return calls.filter((call) => wartende.includes(call.id) && call.callControlId).length;
    };
    await rufeWeiterenAn(zielVon(900));
    assert.equal(await gewaehlteWartende(), 0, "bei belegten Plaetzen wird nicht gewaehlt");
    const ersterAnruf = await anrufVonKundeErreicht(warten, kundeVon(0), () => true);
    await initInhaltAufTestdatenbank(srv, { callId: ersterAnruf.id, agentId: `agent_${AGENT_KENNUNG}` });
    const gebunden = await anrufErreicht(warten, ersterAnruf.id, (anruf) => Boolean(anruf.elevenlabsConversationId));
    const callId = gebunden.id;
    await meldeBein(srv, callId, { typ: "call.playback.ended", status: "completed" });
    await meldeBein(srv, callId, { typ: "call.answered", bein: elVon(callId) });
    await anrufErreicht(warten, callId, (anruf) => Boolean(anruf.bridgedAt));
    await beinLegtAuf(srv, callId);
    await anrufErreicht(warten, callId, (anruf) => anruf.status === "completed" && Boolean(anruf.billedAt));
    await rufeWeiterenAn(zielVon(901));
    assert.equal(await gewaehlteWartende(), 0, "die Leitung zu ElevenLabs besteht noch, auch ein neuer Anruf bekommt keinen Platz");
    await beinLegtAuf(srv, callId, { vomElBein: true });
    await srv.warteBis(t, async () => (await gewaehlteWartende()) > 0);
    await rufeWeiterenAn(zielVon(902));
    assert.equal(await gewaehlteWartende(), 1, "der eine frei gewordene Platz ist vergeben");
  } finally {
    await srv.stop();
  }
});
