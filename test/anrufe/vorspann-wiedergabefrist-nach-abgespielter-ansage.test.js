import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState, waitUntil } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { serverUhrUmgebung, serverUhrVersatzMs, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const WARTE_FRIST_MS = 10_000;
const WIEDERGABE_FRIST_MS = 30_000;
const EL_FRIST_MS = 60_000;
const FRISTEN_TAKT_MS = 200;
const MS_PRO_SEKUNDE = 1_000;

const umgebung = {};

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "6174-wiedergabefrist" }),
    ...serverUhrUmgebung(WIEDERGABE_FRIST_MS, { nurDateNow: true }),
    VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
    EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
    FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS),
  };
  const seed = seedState({
    tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
  });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

const warteAuf = (bedingung) => waitUntil(bedingung, { timeoutMs: WARTE_FRIST_MS });
function aktionen(bein, aktion) {
  const { pfade } = umgebung.attrappe;
  return pfade.filter((pfad) => pfad === `/v2/calls/${bein}/actions/${aktion}`).length;
}
const aufleger = (callId) => [aktionen(calleeVon(callId), "hangup"), aktionen(elVon(callId), "hangup")];
const bruecken = (callId) => aktionen(calleeVon(callId), "bridge");

function sende(callId, typ, payload) {
  const roh = JSON.stringify({ data: { id: `evt-6174-${typ}-${callId}`, event_type: typ, payload } });
  const zeit = String(nowSeconds() + serverUhrVersatzMs(umgebung.srv) / MS_PRO_SEKUNDE);
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

async function abgehobenerAnruf(zaehler) {
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer(zaehler));
  await hebeAb(umgebung.srv, umgebung.signer, callId);
  await warteAuf(() => umgebung.attrappe.waehlbefehle.includes(`vorspann-${callId}-el`) && aktionen(calleeVon(callId), "playback_start") === 1);
  return callId;
}

test("vorspann-wiedergabefrist: nach abgespielter Ansage legt die Frist nicht auf, das später angenommene EL-Bein wird verbunden", async () => {
  const abgespielt = await abgehobenerAnruf(0);
  await sende(abgespielt, "call.playback.ended", { call_control_id: calleeVon(abgespielt), status: "completed" });
  await warteAuf(() => umgebung.srv.stdout.includes(`[el-vorspann] offenlegung_abgespielt call=${abgespielt}`));
  const ohneEnde = await abgehobenerAnruf(1);

  await stelleServerUhrVor(umgebung.srv);
  await warteAuf(() => aufleger(ohneEnde).every((anzahl) => anzahl === 1));
  await sende(abgespielt, "call.answered", { call_control_id: elVon(abgespielt) });
  await warteAuf(() => bruecken(abgespielt) > 0 || aufleger(abgespielt).some((anzahl) => anzahl > 0));

  assert.equal(bruecken(abgespielt), 1);
  assert.deepEqual(aufleger(abgespielt), [0, 0]);
});
