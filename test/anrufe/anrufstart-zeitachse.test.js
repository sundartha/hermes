import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { meldeEreignis, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, legeAnruf, neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };

const mandanten = vorspannMandanten({ kennung: "zeitachse", anzahl: 1, angaben: { ownerName: "Jonas Beispiel" } });
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env }, seed: seedState(mandanten.saat) });
}, GRENZE);

after(() => srv?.stop(), GRENZE);

const befehleAnTelnyx = (callId) => srv.vorspannAttrappe.pfade.filter((pfad) => pfad.includes(callId));

async function anrufIn(callId) {
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === callId);
}

test("Klingelt es beim Angerufenen, laeuft der Anruf unveraendert weiter, Hermes schickt Telnyx keinen Befehl, und im Protokoll steht keine volle Nummer", GRENZE, async () => {
  const nummer = neueAnrufNummer(0);
  const mandant = mandanten.naechster();
  const callId = await legeAnruf(srv, nummer, mandant);
  await srv.hintergrund.abwarten();
  const vorher = await anrufIn(callId);
  const befehleVorher = befehleAnTelnyx(callId);

  await meldeEreignis(srv, callId, { typ: "call.ringing", bein: calleeVon(callId) });
  await srv.hintergrund.abwarten();

  assert.equal(vorher.status, "active");
  assert.deepEqual(await anrufIn(callId), vorher);
  assert.deepEqual(befehleAnTelnyx(callId), befehleVorher, "Klingeln loest keinen Befehl an Telnyx aus");
  assert.ok(srv.stdout.includes(callId), "Vorbedingung: das Protokoll nennt den Anruf");
  assert.ok(!srv.stdout.includes(nummer), "die Nummer des Angerufenen steht im Protokoll");
  assert.ok(!srv.stdout.includes(mandant.e164), "die Nummer des Kunden steht im Protokoll");
});
