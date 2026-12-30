import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { andereInstanzSchreibtZuerst, andereInstanzSpeichertEnde, speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { VERBUNDEN_SQL, calleeVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_NICHT_ERREICHBAR = 503;
const TAKT_MS = 100;
const BETREIBER = seedCall().tenantId;
const GRUND = "zustand_fehlt";

const STAND_SQL = `SELECT c.status, c.failure_reason AS grund, c.ended_at AS ende, c.billed_at IS NOT NULL AS abgerechnet,
    (SELECT count(*)::int FROM usage_event u WHERE u.call_id = c.id AND u.kind = 'voice_minute') AS buchungen,
    (SELECT count(*)::int FROM notification n WHERE n.call_id = c.id) AS meldungen
  FROM call c WHERE c.id = $1`;

const umgebung = {};

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs();
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, kennung: "nachgeholtes_ende", taktMs: TAKT_MS }),
    seed: seedState({ tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, START);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

async function abgehobenerAnruf(id) {
  await umgebung.srv.sql(VERBUNDEN_SQL, [JSON.stringify([{ id, tenant_id: BETREIBER, begonnen: isoVor(95), abgehoben: isoVor(90), verbunden: null, dauer: 36_000 }])]);
  return id;
}

async function stand(callId) {
  const { rows } = await umgebung.srv.sql(STAND_SQL, [callId]);
  const { ende, ...rest } = rows[0];
  return { ...rest, ende: ende && new Date(ende).toISOString() };
}

function meldeAufgelegt(callId) {
  const roh = JSON.stringify({ data: { id: `evt-${callId}`, event_type: "call.hangup", payload: { call_control_id: calleeVon(callId), hangup_cause: "normal_clearing" } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

async function auflegenWaehrendStoerung(t, callId) {
  const stoerung = await stoereDatenbank(t, umgebung.srv.sql, speichernDesEndes(callId));
  assert.equal((await meldeAufgelegt(callId)).status, HTTP_NICHT_ERREICHBAR, "Vorbedingung: das Ende liess sich nicht speichern");
  assert.equal((await stand(callId)).status, "active", "Vorbedingung: der Anruf gilt noch als laufend");
  return stoerung;
}

async function nachgeholt(t, callId) {
  await umgebung.srv.warteBis(t, async () => (await stand(callId)).abgerechnet, [umgebung.attrappe.ereignisse]);
  await umgebung.srv.hintergrund.abwarten();
  return stand(callId);
}

test("holt Hermes das Ende eines gescheiterten Anrufs nach einer Datenbankstoerung selbst nach, bleibt der Fehlergrund erhalten, und es gibt genau eine Buchung und eine Meldung an den Kunden", GRENZE, async (t) => {
  const id = await abgehobenerAnruf("call_nachgeholt_grund");
  const stoerung = await auflegenWaehrendStoerung(t, id);
  await stoerung.beheben();

  const { status, grund, buchungen, meldungen } = await nachgeholt(t, id);
  assert.deepEqual({ status, grund, buchungen, meldungen }, { status: "failed", grund: GRUND, buchungen: 1, meldungen: 1 });
});

test("speichert eine andere Instanz das Ende, bevor diese es nach einer Datenbankstoerung nachholt, rechnet diese den Anruf einmal ab und schickt dem Kunden keine zweite Meldung", GRENZE, async (t) => {
  const id = await abgehobenerAnruf("call_nachgeholt_verloren");
  const endeUm = isoVor(30);
  await andereInstanzSchreibtZuerst(t, umgebung.srv.sql, andereInstanzSpeichertEnde(id, { status: "failed", grund: GRUND, endeUm }));
  const stoerung = await auflegenWaehrendStoerung(t, id);
  await stoerung.beheben();

  const { ende, buchungen, meldungen } = await nachgeholt(t, id);
  assert.equal(ende, endeUm, "Vorbedingung: gespeichert ist das Ende der anderen Instanz");
  assert.equal(buchungen, 1);
  assert.equal(meldungen, 0, "die Meldung schickt die Instanz, die das Ende gespeichert hat");
});
