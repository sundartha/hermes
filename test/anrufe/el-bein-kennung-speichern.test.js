import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { OWNER_TEST_FIRST_NAME, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, neueAnrufNummer, setzeVorAuflegenHaken, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const EINMAL = 1;
const PUBLIC_URL = "https://agent.test";
const SPEICHERFEHLER = "el-bein speichern scheitert in der datenbank";
const SPEICHERN_SCHEITERT_SQL = [
  `CREATE OR REPLACE FUNCTION el_bein_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${SPEICHERFEHLER}'; END $$`,
  `CREATE TRIGGER el_bein_speichern_scheitert BEFORE UPDATE OF el_call_control_id ON call FOR EACH ROW
    WHEN (NEW.el_call_control_id IS DISTINCT FROM OLD.el_call_control_id) EXECUTE FUNCTION el_bein_speichern_scheitert()`,
];
const SPEICHERN_WIEDER_SQL = ["DROP TRIGGER IF EXISTS el_bein_speichern_scheitert ON call", "DROP FUNCTION IF EXISTS el_bein_speichern_scheitert()"];

const umgebung = { vorElAntwort: async () => {}, zaehler: 0 };

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe(() => umgebung.vorElAntwort());
  umgebung.signer = makeTelnyxSigner();
  umgebung.env = vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: PUBLIC_URL, kennung: "3553json" });
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: umgebung.env,
    seed: seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, { timeout: ZEITGRENZE_MS });

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
}, { timeout: ZEITGRENZE_MS });

const anrufImStand = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);
const anrufIn = async (id) => anrufImStand(await umgebung.srv.leseSpeicher(), id);
const elBeinGespeichert = (t, callId) =>
  umgebung.srv.warteBis(t, async () => anrufImStand(await umgebung.srv.leseSpeicher(), callId).elCallControlId === elVon(callId));

async function fuehreAus(srv, befehle) {
  for (const befehl of befehle) await srv.sql(befehl);
}

const neuerAnruf = () => legeAnruf(umgebung.srv, neueAnrufNummer((umgebung.zaehler += EINMAL)));
const hebeAbIn = (callId) => hebeAb(umgebung.srv, umgebung.signer, callId);

test("3553-K1: die Kennung des EL-Beins steht nach der Wahl in der Ablage", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await neuerAnruf();
  assert.equal((await anrufIn(callId)).elCallControlId ?? null, null);
  assert.equal((await hebeAbIn(callId)).status, HTTP_OK);
  await elBeinGespeichert(t, callId);
});

test("3553-K1: scheitert das Speichern, laeuft der Anruf weiter und der Fehler steht nur im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = umgebung;
  umgebung.vorElAntwort = () => fuehreAus(srv, SPEICHERN_SCHEITERT_SQL);
  const callId = await neuerAnruf();
  assert.ok(callId);
  try {
    assert.equal((await hebeAbIn(callId)).status, HTTP_OK);
    await srv.warteBis(t, () => srv.stdout.includes(`[el-vorspann] el-wahl fehlgeschlagen call=${callId}:`));
  } finally {
    umgebung.vorElAntwort = async () => {};
    await fuehreAus(srv, SPEICHERN_WIEDER_SQL);
  }
  assert.ok(srv.stdout.includes(`el-wahl fehlgeschlagen call=${callId}: ${SPEICHERFEHLER}`), `der Speicherfehler aus der Datenbank steht im Log:\n${srv.stdout}`);
  assert.ok(!srv.stdout.includes(`el-bein-speichern fehlgeschlagen call=${callId}`), srv.stdout);
  assert.ok(!srv.stdout.includes(`abheben fehlgeschlagen call=${callId}`), srv.stdout);
});

test("3553-K2: nach einem Neustart kennt Hermes das EL-Bein und legt beim Abbrechen beide Beine auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await neuerAnruf();
  assert.equal((await hebeAbIn(callId)).status, HTTP_OK);
  await elBeinGespeichert(t, callId);
  umgebung.srv = await umgebung.srv.neustart();
  assert.equal((await anrufIn(callId)).elCallControlId, elVon(callId));
  const { pfade } = umgebung.attrappe;
  const vorher = pfade.length;
  const beendet = await abrufMitFrist(`${umgebung.srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
  assert.equal(beendet.status, HTTP_OK);
  const aufgelegt = () => pfade.slice(vorher).filter((pfad) => pfad.endsWith("/actions/hangup")).sort();
  const auflegen = new EventEmitter();
  setzeVorAuflegenHaken(async () => void auflegen.emit("aenderung"));
  try {
    await umgebung.srv.warteBis(t, () => aufgelegt().length >= 2, [auflegen]);
  } finally {
    setzeVorAuflegenHaken(async () => {});
  }
  assert.deepEqual(aufgelegt(), [`/v2/calls/${calleeVon(callId)}/actions/hangup`, `/v2/calls/${elVon(callId)}/actions/hangup`]);
});
