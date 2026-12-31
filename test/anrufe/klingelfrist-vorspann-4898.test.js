import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { after, before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const GRENZE = { timeout: 120_000 };
const MS_JE_S = 1000;
const KLINGELFRIST_MS = 75_000;
const HTTP_OK = 200;
const KLINGELFRIST_STEHT = "SELECT 1 FROM anruf_frist WHERE call_id = $1 AND art = 'klingel'";
const ANSAGE_BEENDET = "SELECT 1 FROM vorspann_zustand WHERE call_id = $1 AND stand->'WIEDERGABE' IS NOT NULL";

const STOERUNG_ANLEGEN_SQL = "CREATE FUNCTION klingelfrist_stoeren() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Klingelfrist nicht speicherbar'; END $$";
const KLINGELFRIST_STOEREN_SQL =
  "CREATE TRIGGER klingelfrist_stoeren BEFORE INSERT ON anruf_frist FOR EACH ROW WHEN (NEW.art = 'klingel') EXECUTE FUNCTION klingelfrist_stoeren()";
const KLINGELFRIST_BEHEBEN_SQL = "DROP FUNCTION IF EXISTS klingelfrist_stoeren() CASCADE";

const umgebung = {};
const attrappeGeaendert = new EventEmitter();
let testUhrMs = nowSeconds() * MS_JE_S;
let nummer = 0;

const meldendesAnhaengen = (liste) => (...eintraege) => {
  const laenge = Array.prototype.push.apply(liste, eintraege);
  attrappeGeaendert.emit("aenderung");
  return laenge;
};

before(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.attrappe.pfade.push = meldendesAnhaengen(umgebung.attrappe.pfade);
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "4898-klingel" }),
    FRISTEN_TAKT_MS: "200",
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
  await umgebung.srv.uhr.stellen(new Date(testUhrMs).toISOString());
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
}, GRENZE);

const warteAuf = (t, bedingung) => umgebung.srv.warteBis(t, bedingung, [attrappeGeaendert]);
const gibtZeile = async (sql, callId) => {
  const { rows } = await umgebung.srv.sql(sql, [callId]);
  return rows.length === 1;
};
const anrufIn = async (callId) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === callId);
};
const beendet = async (callId) => (await anrufIn(callId)).status !== "active";
const auflegungen = (callId) => {
  const { pfade } = umgebung.attrappe;
  return pfade.filter((pfad) => pfad.includes(calleeVon(callId)) && pfad.endsWith("/actions/hangup")).length;
};

async function stelleVor(ms) {
  await uhrVorstellen(umgebung.srv, ms);
  testUhrMs += ms;
}

async function klingelnderAnruf(t) {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer((nummer += 1)));
  assert.ok(callId, "Hermes nimmt den Anruf an");
  await warteAuf(t, () => gibtZeile(KLINGELFRIST_STEHT, callId));
  return callId;
}

async function sende(callId, typ, bein) {
  const roh = JSON.stringify({ data: { id: `evt-4898-${typ}-${bein}`, event_type: typ, payload: { call_control_id: bein, status: "completed" } } });
  const zeit = String(Math.floor(testUhrMs / MS_JE_S));
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
  assert.equal(antwort.status, HTTP_OK, `Hermes nimmt ${typ} von Telnyx an`);
}

async function verbinde(t, callId) {
  await sende(callId, "call.answered", calleeVon(callId));
  await warteAuf(t, async () => (await anrufIn(callId)).elCallControlId === elVon(callId));
  await sende(callId, "call.playback.ended", calleeVon(callId));
  await warteAuf(t, () => gibtZeile(ANSAGE_BEENDET, callId));
  await sende(callId, "call.answered", elVon(callId));
  await warteAuf(t, async () => Boolean((await anrufIn(callId)).bridgedAt));
}

async function lasseKlingelfristVerstreichen(t) {
  await stelleVor(1);
  const spaeterGewaehltUndNieAbgehoben = await klingelnderAnruf(t);
  await stelleVor(KLINGELFRIST_MS);
  await warteAuf(t, () => beendet(spaeterGewaehltUndNieAbgehoben));
}

test("4898 K1/K3: hebt niemand ab, legt Hermes nach 75 Sekunden genau einmal auf und meldet no-answer, eine Millisekunde vorher noch nicht", GRENZE, async (t) => {
  const eineMillisekundeFrueher = await klingelnderAnruf(t);
  await stelleVor(1);
  const callId = await klingelnderAnruf(t);

  await stelleVor(KLINGELFRIST_MS - 1);
  await warteAuf(t, () => beendet(eineMillisekundeFrueher));
  assert.equal((await anrufIn(callId)).status, "active", "1 ms vor Ablauf klingelt es weiter");
  assert.equal(auflegungen(callId), 0, "1 ms vor Ablauf ist nicht aufgelegt");

  await stelleVor(1);
  await warteAuf(t, () => beendet(callId));
  assert.equal(auflegungen(callId), 1, "Telnyx bekommt genau ein Auflegen");
  assert.equal((await anrufIn(callId)).answeredAt ?? null, null);
  const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  const { status, failureReason } = await antwort.json();
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "no-answer" });
});

test("4898 K4: hebt der Angerufene vor Ablauf der Klingelfrist ab, läuft das Gespräch danach weiter", GRENZE, async (t) => {
  const callId = await klingelnderAnruf(t);
  await verbinde(t, callId);
  await lasseKlingelfristVerstreichen(t);

  const { status, answeredAt, failureReason } = await anrufIn(callId);
  assert.equal(status, "active");
  assert.ok(answeredAt);
  assert.equal(failureReason ?? null, null);
  assert.equal(auflegungen(callId), 0, "das laufende Gespräch wird nicht aufgelegt");
});

test("4898: meldet Telnyx vor Ablauf der Klingelfrist, dass niemand abgehoben hat, legt die Frist nichts mehr auf", GRENZE, async (t) => {
  const callId = await klingelnderAnruf(t);
  await sende(callId, "call.hangup", calleeVon(callId));
  await warteAuf(t, () => beendet(callId));
  await lasseKlingelfristVerstreichen(t);

  const { status, failureReason } = await anrufIn(callId);
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "no-answer" });
  assert.equal(auflegungen(callId), 0);
});

test("4898: ist der Anruf vor Ablauf der Klingelfrist abgebrochen, bleibt er abgebrochen und wird kein zweites Mal aufgelegt", GRENZE, async (t) => {
  const callId = await klingelnderAnruf(t);
  const abbruch = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(abbruch.status, HTTP_OK);
  await warteAuf(t, () => auflegungen(callId) === 1);
  await sende(callId, "call.hangup", calleeVon(callId));
  await lasseKlingelfristVerstreichen(t);

  const { status, failureReason } = await anrufIn(callId);
  assert.equal(status, "cancelled");
  assert.equal(failureReason ?? null, null);
  assert.equal(auflegungen(callId), 1);
});

test("4898: kann Hermes die Klingelfrist nicht speichern, legt es sofort auf und meldet no-answer, statt endlos klingeln zu lassen", GRENZE, async (t) => {
  await umgebung.srv.sql("DELETE FROM leitungsplatz");
  t.after(() => umgebung.srv.sql(KLINGELFRIST_BEHEBEN_SQL));
  await umgebung.srv.sql(STOERUNG_ANLEGEN_SQL);
  await umgebung.srv.sql(KLINGELFRIST_STOEREN_SQL);
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer((nummer += 1)));
  await warteAuf(t, () => beendet(callId));

  const { status, failureReason, answeredAt } = await anrufIn(callId);
  assert.deepEqual({ status, failureReason, answeredAt: answeredAt ?? null }, { status: "failed", failureReason: "no-answer", answeredAt: null });
  assert.equal(auflegungen(callId), 1);
});
